/**
 * Amazon注文 自動消込エンジン（API）
 * - pending かつ (jan_code IS NULL OR condition_id IS NULL) を最大20件取得し、SP で JAN・condition・ASIN を補完（products は既存 JAN の asin のみ UPDATE）
 * - 続けて pending を最大20件マッチング（sku_mappings セット・コンディション正規化・Used 安全装置・引き当て時は order_id のみ。settled_at は本消込まで NULL）
 */
import { allocateDuplicateOrder } from "@/lib/amazon-duplicate-allocation";
import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import {
  AMAZON_ORDER_STATUS_MANUAL_REQUIRED,
  AMAZON_ORDER_STATUS_PENDING,
  AMAZON_ORDER_STATUS_RECONCILED,
  isStockAndSalesAlreadyFinished,
  linkedRootsCoverOrder,
  orderQuantityNeedingStock,
  requiredSettledRootCount,
} from "@/lib/amazon-order-reconciliation-status";
import { normalizeOrderCondition, normalizeStockCondition } from "@/lib/amazon-condition-match";
import { healReconcileOrdersFromSpApi } from "@/lib/amazon-reconcile-sp-heal";
import { INBOUND_FILTER_SALABLE_FOR_ALLOCATION } from "@/lib/inbound-stock-status";
import { assignOrderIdToRootsAndDescendants, expandWithDescendantIds } from "@/lib/inventory-assembly";

/** inbound_items.id は PostgREST 経由で number になることが多く、string 前提の localeCompare は落ちる */
function compareInboundRowId(a: unknown, b: unknown): number {
  const na = typeof a === "number" ? a : Number(a);
  const nb = typeof b === "number" ? b : Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return String(a ?? "").localeCompare(String(b ?? ""));
}

function sortFifo(a: { id: unknown; created_at: string | null }, b: { id: unknown; created_at: string | null }): number {
  const ta = a.created_at ? Date.parse(a.created_at) : 0;
  const tb = b.created_at ? Date.parse(b.created_at) : 0;
  if (ta !== tb) return ta - tb;
  return compareInboundRowId(a.id, b.id);
}

async function updateAmazonOrderReconciliation(
  orderRowId: string,
  status: typeof AMAZON_ORDER_STATUS_RECONCILED | typeof AMAZON_ORDER_STATUS_MANUAL_REQUIRED,
  jan: string | null
): Promise<{ error: Error | null }> {
  const { error } = await supabase
    .from("amazon_orders")
    .update({
      reconciliation_status: status,
      jan_code: jan,
      updated_at: new Date().toISOString(),
    })
    .eq("id", orderRowId);
  return { error: error ? new Error(error.message) : null };
}

async function unlinkInboundFromOrder(inboundIds: number[], amazonOrderId: string): Promise<void> {
  if (inboundIds.length === 0) return;
  const allIds = await expandWithDescendantIds(inboundIds);
  await supabase
    .from("inbound_items")
    .update({ order_id: null, settled_at: null })
    .in("id", allIds)
    .eq("order_id", amazonOrderId);
}

/** sku_mappings から JAN が一意に定まるときだけ返す（複数構成のセットは null） */
function uniqueJanFromSkuMappings(mapList: Array<{ jan_code: unknown }>): string | null {
  const jans = new Set<string>();
  for (const m of mapList) {
    const j = String(m.jan_code ?? "").trim();
    if (j) jans.add(j);
  }
  if (jans.size !== 1) return null;
  const [only] = [...jans];
  return only ?? null;
}

function filterAvailableByOrderId<T extends { order_id: string | null }>(
  rows: T[],
  amazonOrderId: string
): T[] {
  const oidWant = String(amazonOrderId).trim();
  return rows.filter((row) => {
    const oid = row.order_id != null ? String(row.order_id).trim() : "";
    return !oid || oid === oidWant;
  });
}

/** 必要数ぶん注文番号が付いていれば、未決済でも別の在庫を探さない */
async function restoreIfLinkedStockCoversOrder(order: {
  id: string;
  amazon_order_id: string;
  jan_code: string | null;
}): Promise<boolean> {
  const orderId = String(order.amazon_order_id ?? "").trim();
  if (!orderId) return false;

  const { data: lines, error: lineErr } = await supabase
    .from("amazon_orders")
    .select("quantity, reconciliation_status")
    .eq("amazon_order_id", orderId);
  if (lineErr) throw lineErr;

  const needed = orderQuantityNeedingStock(lines ?? []);
  const { count, error: countErr } = await supabase
    .from("inbound_items")
    .select("id", { count: "exact", head: true })
    .eq("order_id", orderId)
    .is("parent_item_id", null);
  if (countErr) throw countErr;
  if (!linkedRootsCoverOrder(count ?? 0, needed)) return false;

  const jan = String(order.jan_code ?? "").trim() || null;
  const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_RECONCILED, jan);
  if (error) throw error;
  return true;
}

/** 在庫の本消込と売上消込が済んでいる注文は、未引当在庫を探さず消込済みのままにする */
async function restoreIfStockAndSalesAlreadyFinished(order: {
  id: string;
  amazon_order_id: string;
  sku: string | null;
  quantity: number | null;
  jan_code: string | null;
}): Promise<boolean> {
  const orderId = String(order.amazon_order_id ?? "").trim();
  if (!orderId) return false;

  const { data: lines, error: lineErr } = await supabase
    .from("amazon_orders")
    .select("sku, quantity, reconciliation_status")
    .eq("amazon_order_id", orderId);
  if (lineErr) throw lineErr;

  const orderLines = (lines ?? []) as Array<{ sku: string | null; quantity: number | null; reconciliation_status: string | null }>;
  const skus = [...new Set(orderLines.map((line) => String(line.sku ?? "").trim()).filter(Boolean))];
  const { data: mappings, error: mapErr } = skus.length
    ? await supabase.from("sku_mappings").select("sku, quantity").eq("platform", "Amazon").in("sku", skus)
    : { data: [], error: null };
  if (mapErr) throw mapErr;

  const required = requiredSettledRootCount(orderLines, mappings ?? []);
  const { count, error: countErr } = await supabase
    .from("inbound_items")
    .select("id", { count: "exact", head: true })
    .eq("order_id", orderId)
    .not("settled_at", "is", null)
    .is("parent_item_id", null);
  if (countErr) throw countErr;

  const { data: sales, error: salesErr } = await supabase
    .from("sales_transactions")
    .select("status")
    .eq("amazon_order_id", orderId);
  if (salesErr) throw salesErr;

  const statuses = (sales ?? []).map((row) => (row as { status?: string | null }).status);
  if (!isStockAndSalesAlreadyFinished(count ?? 0, required, statuses)) return false;

  const jan = String(order.jan_code ?? "").trim() || null;
  const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_RECONCILED, jan);
  if (error) throw error;
  return true;
}

async function finalizeReconciledInboundIds(
  inboundIds: number[],
  amazonOrderId: string,
  orderRowId: string,
  janForRow: string
): Promise<void> {
  const linked: number[] = [];
  try {
    const allLinked = await assignOrderIdToRootsAndDescendants(inboundIds, amazonOrderId);
    linked.push(...allLinked);
  } catch (e) {
    await unlinkInboundFromOrder(linked.length ? linked : inboundIds, amazonOrderId);
    throw e;
  }
  const { error: oErr } = await updateAmazonOrderReconciliation(orderRowId, AMAZON_ORDER_STATUS_RECONCILED, janForRow);
  if (oErr) {
    await unlinkInboundFromOrder(inboundIds, amazonOrderId);
    throw oErr;
  }
}

export async function POST() {
  try {
    const { data: healTargets, error: healFetchErr } = await supabase
      .from("amazon_orders")
      .select("id, amazon_order_id, sku, condition_id, quantity, jan_code, asin")
      .eq("reconciliation_status", AMAZON_ORDER_STATUS_PENDING)
      .or("jan_code.is.null,condition_id.is.null")
      .order("created_at", { ascending: true })
      .limit(20);

    if (healFetchErr) throw healFetchErr;
    await healReconcileOrdersFromSpApi(supabase, healTargets ?? []);

    const { data: pendingOrders, error: fetchError } = await supabase
      .from("amazon_orders")
      .select("id, amazon_order_id, sku, condition_id, quantity, jan_code, asin")
      .eq("reconciliation_status", AMAZON_ORDER_STATUS_PENDING)
      .order("created_at", { ascending: true })
      .limit(20);

    if (fetchError) throw fetchError;
    if (!pendingOrders?.length) {
      return NextResponse.json({
        ok: true,
        message: "対象のpending注文がありません。",
        processed: 0,
        completed: 0,
        manual_required: 0,
        skipped_used_safety: 0,
      });
    }

    let completed = 0;
    let manualRequired = 0;
    let skippedUsedSafety = 0;
    const manualReasons: Array<{ order_id: string; reason: string }> = [];

    for (const order of pendingOrders) {
      const orderId = order.amazon_order_id;
      const orderQty = Math.max(1, Number(order.quantity) || 1);
      const sku = String(order.sku ?? "").trim();

      // 同一 SKU の複数行は、行ごとの在庫割当を区別できない。
      // 原子的な不足分の取得が用意できるまで、総数だけで復元しない。
      const { data: orderLines, error: orderLinesErr } = await supabase
        .from("amazon_orders")
        .select("sku, quantity, reconciliation_status, jan_code, condition_id")
        .eq("amazon_order_id", orderId);
      if (orderLinesErr) throw orderLinesErr;
      const counts = new Map<string, number>();
      for (const line of orderLines ?? []) {
        const status = String(line.reconciliation_status ?? "").trim().toLowerCase();
        if (["canceled", "cancelled", "returned"].includes(status)) continue;
        const lineSku = String(line.sku ?? "").trim();
        if (lineSku) counts.set(lineSku, (counts.get(lineSku) ?? 0) + 1);
      }
      if ([...counts.values()].some((count) => count >= 2)) {
        let result: { ok: boolean; reason: string };
        try {
          result = await allocateDuplicateOrder(supabase, orderId, orderLines ?? []);
        } catch (e) {
          result = { ok: false, reason: `同じSKUの複数行の引当で失敗: ${e instanceof Error ? e.message : String(e)}` };
        }
        const { error } = await updateAmazonOrderReconciliation(
          order.id, result.ok ? AMAZON_ORDER_STATUS_RECONCILED : AMAZON_ORDER_STATUS_MANUAL_REQUIRED,
          String(order.jan_code ?? "").trim() || null
        );
        if (error) throw error;
        if (result.ok) completed++;
        else { manualRequired++; manualReasons.push({ order_id: orderId, reason: result.reason }); }
        continue;
      }

      if (await restoreIfLinkedStockCoversOrder(order) || (await restoreIfStockAndSalesAlreadyFinished(order))) {
        console.log(`\n=== 注文 ${orderId} は必要数の在庫が付いているため再引当をスキップ ===`);
        completed++;
        continue;
      }

      console.log(`\n=== 🔍 注文チェック: ${orderId} ===`);
      console.log(`SKU: ${sku}, コンディション: ${order.condition_id}, 注文JAN: ${order.jan_code}`);

      const orderCond = normalizeOrderCondition(order.condition_id);
      if (!orderCond) {
        console.log(`❌ 注文コンディションを new/used に判定できない: ${order.condition_id}`);
        const { error } = await updateAmazonOrderReconciliation(
          order.id,
          AMAZON_ORDER_STATUS_MANUAL_REQUIRED,
          String(order.jan_code ?? "").trim() || null
        );
        if (error) throw error;
        manualRequired++;
        continue;
      }

      const { data: mappings } = await supabase
        .from("sku_mappings")
        .select("jan_code, quantity")
        .eq("sku", sku)
        .eq("platform", "Amazon");

      const mapList = mappings ?? [];
      const isSetProduct =
        mapList.length > 0 && (mapList.length > 1 || (Number(mapList[0].quantity) || 1) > 1);

      if (isSetProduct) {
        if (orderCond === "used" && orderQty >= 2) {
          // 中古セット（複数個）は誤消込リスクが高いため、自動確定せず手動確認へ
          const janForRow =
            String(order.jan_code ?? "").trim() ||
            uniqueJanFromSkuMappings(mapList) ||
            String(mapList[0]?.jan_code ?? "").trim() ||
            null;
          const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, janForRow);
          if (error) throw error;
          manualRequired++;
          skippedUsedSafety++;
          continue;
        }
        try {
          const collectedIds: number[] = [];
          let setOk = true;
          let usedSafetyAbortSet = false;
          for (const m of mapList) {
            const need = (Number(m.quantity) || 1) * orderQty;
            const { data: stockRows, error: stockErr } = await supabase
              .from("inbound_items")
              .select("id, condition_type, created_at, order_id")
              .eq("jan_code", m.jan_code)
              .is("settled_at", null)
              .is("parent_item_id", null)
              .or(INBOUND_FILTER_SALABLE_FOR_ALLOCATION);
            if (stockErr) throw stockErr;
            const available = filterAvailableByOrderId(stockRows ?? [], orderId);
            const matching = available
              .filter((row) => normalizeStockCondition(row.condition_type) === orderCond)
              .sort(sortFifo);
            if (matching.length < need) {
              setOk = false;
              break;
            }
            if (orderCond === "used" && matching.length > need) {
              setOk = false;
              usedSafetyAbortSet = true;
              break;
            }
            collectedIds.push(...matching.slice(0, need).map((r) => r.id));
          }
          if (usedSafetyAbortSet) {
            // 中古セットで候補が余る=誤消込リスクが高い → 手動へ
            const janForRow =
              String(order.jan_code ?? "").trim() ||
              uniqueJanFromSkuMappings(mapList) ||
              String(mapList[0]?.jan_code ?? "").trim() ||
              null;
            const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, janForRow);
            if (error) throw error;
            manualRequired++;
            skippedUsedSafety++;
            continue;
          }
          if (setOk && collectedIds.length > 0) {
            const janForRow =
              String(order.jan_code ?? "").trim() ||
              uniqueJanFromSkuMappings(mapList) ||
              String(mapList[0]?.jan_code ?? "").trim() ||
              null;
            if (!janForRow) {
              const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, null);
              if (error) throw error;
              manualRequired++;
              continue;
            }
            await finalizeReconciledInboundIds(collectedIds, orderId, order.id, janForRow);
            completed++;
            continue;
          }
        } catch (e) {
          console.error("[amazon/reconcile] set product path failed order id=%s:", order.id, e);
        }
      }

      let jan = String(order.jan_code ?? "").trim();
      if (!jan) {
        const fromMaps = uniqueJanFromSkuMappings(mapList);
        if (fromMaps) jan = fromMaps;
      }
      if (!jan) {
        console.log("❌ jan_code が空のため手動確認");
        const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, null);
        if (error) throw error;
        manualRequired++;
        continue;
      }

      const { data: stockRows, error: stockErr } = await supabase
        .from("inbound_items")
        .select("id, condition_type, created_at, order_id")
        .eq("jan_code", jan)
        .is("settled_at", null)
        .is("parent_item_id", null)
        .or(INBOUND_FILTER_SALABLE_FOR_ALLOCATION);

      if (stockErr) throw stockErr;

      const available = filterAvailableByOrderId(stockRows ?? [], orderId);

      const matching = available
        .filter((row) => normalizeStockCondition(row.condition_type) === orderCond)
        .sort(sortFifo);

      console.log(`📦 JAN一致・未販売・条件一致: ${matching.length} 件（注文側=${orderCond}, 必要数=${orderQty}）`);

      const finalizeReconciled = async (pick: typeof matching) => {
        await finalizeReconciledInboundIds(
          pick.map((p) => p.id),
          orderId,
          order.id,
          jan
        );
        completed++;
      };

      try {
        if (orderCond === "new") {
          console.log(
            `📦 引当テスト: 注文ID=[${order.id}], 注文Cond=[${orderCond}], 必要数=[${orderQty}], 利用可能在庫数=[${available.length}], 条件一致在庫数=[${matching.length}], 検索JAN=[${jan}]`
          );
          if (matching.length >= orderQty) {
            await finalizeReconciled(matching.slice(0, orderQty));
          } else {
            const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, jan);
            if (error) throw error;
            manualRequired++;
          }
          continue;
        }

        // 中古（Used）は「候補が1件だけ」のときだけ自動確定。それ以外は manual_required へ回す。
        if (matching.length === 1 && orderQty === 1) {
          await finalizeReconciled(matching);
          continue;
        }

        const { error } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, jan);
        if (error) throw error;
        manualRequired++;
        skippedUsedSafety++;
        continue;
      } catch (e) {
        console.error("[amazon/reconcile] order row id=%s rollback or failure:", order.id, e);
        const { error: mErr } = await updateAmazonOrderReconciliation(order.id, AMAZON_ORDER_STATUS_MANUAL_REQUIRED, jan);
        if (mErr) throw mErr;
        manualRequired++;
      }
    }

    return NextResponse.json({
      ok: true,
      message: "消込処理を実行しました。",
      processed: pendingOrders.length,
      completed,
      manual_required: manualRequired,
      skipped_used_safety: skippedUsedSafety,
      manual_reasons: manualReasons,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "消込処理に失敗しました。";
    console.error("[amazon/reconcile]", e);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
