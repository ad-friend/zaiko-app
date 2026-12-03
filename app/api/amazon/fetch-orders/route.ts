/**
 * Amazon注文取得API (GET)
 * SP-API で注文一覧・Order Items を取得し、amazon_orders に upsert する。
 * 明細の ASIN はそのまま asin カラムに保存（JAN変換は行わない。消込は注文asinと在庫asinの一致で行う）。
 */
import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { mergeFetchedOrders, type ExistingOrderRow } from "@/lib/amazon-order-fetch-merge";
import { handleOrderCancellation } from "@/lib/amazon-cancellation";
import { buildLocalJanLookupMaps, resolveJanFromLocalMaps } from "@/lib/amazon-order-local-jan";
import { amazonOrderItemQuantity } from "@/lib/amazon-order-item-quantity";

export const maxDuration = 300;
const MARKETPLACE_ID_JP = "A1VC38T7YXB528";

function normalizeConditionId(conditionId: string | null | undefined): "New" | "Used" {
  const c = String(conditionId ?? "").trim().toLowerCase();
  if (c === "") return "New";
  // SP-API の ConditionId が数値（例: "11"）で返るケースがある
  // 11 は New（新品）として扱う
  if (c === "11") return "New";
  if (c === "new" || c === "newitem" || c === "new_item") return "New";
  return "Used";
}

function parseDateRange(startDate: string | null, endDate: string | null): { createdAfter: string; createdBefore: string } {
  let createdAfter: string;
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())) {
    createdAfter = `${startDate.trim()}T00:00:00Z`;
  } else {
    const d = new Date();
    d.setDate(d.getDate() - 14);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    createdAfter = `${y}-${m}-${day}T00:00:00Z`;
  }
  // SP-APIの「2分ルール」回避: Now を直接渡さず、少し過去（5分前）を指定する（常にクランプする）
  const safeNow = new Date();
  safeNow.setMinutes(safeNow.getMinutes() - 5);
  const safeBefore = safeNow.toISOString().slice(0, 19) + "Z";

  let createdBeforeFromEndDate: string | null = null;
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim())) {
    const endDay = new Date(endDate.trim() + "T00:00:00Z");
    endDay.setUTCDate(endDay.getUTCDate() + 1);
    createdBeforeFromEndDate = endDay.toISOString().slice(0, 19) + "Z";
  }

  const createdBefore =
    createdBeforeFromEndDate && new Date(createdBeforeFromEndDate) < new Date(safeBefore)
      ? createdBeforeFromEndDate
      : safeBefore;
  return { createdAfter, createdBefore };
}

function parseMinutesRange(minutesRaw: string | null): number | null {
  const n = minutesRaw == null ? NaN : Number(String(minutesRaw).trim());
  if (!Number.isFinite(n)) return null;
  const m = Math.floor(n);
  if (m < 1) return null;
  // 極端に大きいと負荷が跳ねるので上限を設ける（毎分ジョブ向け）
  return Math.min(m, 60 * 24);
}

function createSpClient() {
  const clientId = process.env.SP_API_CLIENT_ID;
  const clientSecret = process.env.SP_API_CLIENT_SECRET;
  const refreshToken = process.env.SP_API_REFRESH_TOKEN;
  const accessKey = process.env.SP_API_AWS_ACCESS_KEY;
  const secretKey = process.env.SP_API_AWS_SECRET_KEY;
  if (!clientId || !clientSecret || !refreshToken || !accessKey || !secretKey) {
    throw new Error("SP-APIの認証情報が不足しています（.env.local の SP_API_* を確認してください）");
  }
  const SellingPartnerAPI = require("amazon-sp-api");
  return new SellingPartnerAPI({
    region: "fe",
    refresh_token: refreshToken,
    credentials: {
      SELLING_PARTNER_APP_CLIENT_ID: clientId,
      SELLING_PARTNER_APP_CLIENT_SECRET: clientSecret,
      AWS_ACCESS_KEY_ID: accessKey,
      AWS_SECRET_ACCESS_KEY: secretKey,
      AWS_SELLING_PARTNER_ROLE: "",
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    const minutes = parseMinutesRange(searchParams.get("minutes"));
    let { createdAfter, createdBefore } = parseDateRange(startDate, endDate);
    if (minutes != null && !startDate) {
      const d = new Date();
      d.setMinutes(d.getMinutes() - minutes);
      createdAfter = d.toISOString().slice(0, 19) + "Z";
    }
    // 念のため逆転防止（createdBefore は Now-5分）
    if (new Date(createdAfter) >= new Date(createdBefore)) {
      const b = new Date(createdBefore);
      b.setMinutes(b.getMinutes() - 1);
      createdAfter = b.toISOString().slice(0, 19) + "Z";
    }

    const spClient = createSpClient();

    const allOrders: Array<{ AmazonOrderId: string; OrderStatus?: string }> = [];
    let nextToken: string | null = null;

    do {
      const query: Record<string, unknown> = {
        CreatedAfter: createdAfter,
        CreatedBefore: createdBefore,
        MarketplaceIds: [MARKETPLACE_ID_JP],
        OrderStatuses: ["Unshipped", "PartiallyShipped", "Shipped", "Canceled"],
      };
      if (nextToken) query.NextToken = nextToken;

      const ordersRes = (await spClient.callAPI({
        operation: "getOrders",
        endpoint: "orders",
        query,
      })) as { Orders?: Array<{ AmazonOrderId: string; OrderStatus?: string }>; NextToken?: string };

      const orders = ordersRes?.Orders ?? [];
      allOrders.push(...orders);
      nextToken = ordersRes?.NextToken ?? null;
      if (nextToken) await sleep(1000);
    } while (nextToken);

    const rows: Array<{
      amazon_order_id: string;
      sku: string;
      line_index: number;
      quantity: number;
      condition_id: string;
      reconciliation_status: string;
      jan_code: string | null;
      asin: string | null;
    }> = [];
    const seenOrderIds = new Set<string>();

    for (const order of allOrders) {
      const amazonOrderId = order.AmazonOrderId;
      if (!amazonOrderId) continue;

      // 発送前キャンセル（Canceled）: 引き当てを巻き戻す
      if (order.OrderStatus === "Canceled") {
        const cancelRes = await handleOrderCancellation(amazonOrderId);
        if (!cancelRes.ok) throw new Error(cancelRes.message);
        continue;
      }

      if (seenOrderIds.has(amazonOrderId)) continue;
      seenOrderIds.add(amazonOrderId);

      let orderItems: Array<{
        SellerSKU?: string;
        ASIN?: string;
        QuantityOrdered?: number;
        ConditionId?: string;
      }> = [];
      let fetchSuccess = false;

      // API制限対策：最大3回までリトライする
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const itemsRes = (await spClient.callAPI({
            operation: "getOrderItems",
            endpoint: "orders",
            path: { orderId: amazonOrderId },
          })) as { OrderItems?: typeof orderItems };
          
          orderItems = itemsRes?.OrderItems ?? [];
          fetchSuccess = true;
          await sleep(500); // 成功時も少し待機してAPI制限を予防
          break; // 成功したらリトライループを抜ける
        } catch (e) {
          console.warn(`[fetch-orders] getOrderItems failed: ${amazonOrderId} (試行 ${attempt}/3)`, e);
          if (attempt < 3) {
            await sleep(2000); // エラー時は2秒待機して再挑戦
          }
        }
      }

      // 3回やってもダメだった場合
      if (!fetchSuccess) {
        console.warn(`[fetch-orders] ${amazonOrderId} の明細取得を断念。ASINなしで保存を続行します。`);
        // ここにあった continue; を削除したため、スキップされずに空のまま保存されます
      }

      orderItems.forEach((item, lineIndex) => {
        const sku = String(item.SellerSKU ?? "").trim();
        const qty = amazonOrderItemQuantity(item.QuantityOrdered);
        if (qty == null) return;
        const conditionId = normalizeConditionId(item.ConditionId);
        const asin = item.ASIN ? String(item.ASIN).trim() : null;

        rows.push({
          amazon_order_id: amazonOrderId,
          sku: sku || "UNKNOWN",
          line_index: lineIndex,
          quantity: qty,
          condition_id: conditionId,
          reconciliation_status: "pending",
          jan_code: null,
          asin,
        });
      });

      await sleep(300);
    }

    if (rows.length === 0) {
      return NextResponse.json({
        ok: true,
        message: "取得した注文は0件でした。",
        ordersFetched: allOrders.length,
        orderItemsProcessed: 0,
        rowsUpserted: 0,
      });
    }

    const asinList = rows.map((r) => r.asin).filter((a): a is string => Boolean(a));
    const skuList = rows.map((r) => r.sku);
    const { asinToJan, skuToJan } = await buildLocalJanLookupMaps(supabase, asinList, skuList);
    for (const r of rows) {
      r.jan_code = resolveJanFromLocalMaps(r.sku, r.asin, asinToJan, skuToJan);
    }

    const distinctOrderIds = [...new Set(rows.map((r) => r.amazon_order_id))];
    // 既にある注文の行を読む（読めなければ止める。「行がない」と見て入れ直さないため）
    const existingRows: ExistingOrderRow[] = [];
    for (let i = 0; i < distinctOrderIds.length; i += 100) {
      let lastId = 0;
      while (true) {
        const { data, error: readError } = await supabase
          .from("amazon_orders")
          .select("id, amazon_order_id, sku, line_index, quantity, jan_code, asin")
          .in("amazon_order_id", distinctOrderIds.slice(i, i + 100))
          .gt("id", lastId)
          .order("id", { ascending: true })
          .limit(1000);
        if (readError) throw readError;
        existingRows.push(...(data ?? []));
        if (!data || data.length < 1000) break;
        lastId = data[data.length - 1].id;
      }
    }

    // 既にある注文は足さない・上書きしない。空の JAN・ASIN だけ埋める。中身が違う注文は書かずに数える
    const { insertRows, fills, differenceOrderIds } = mergeFetchedOrders(rows, existingRows);

    let rowsUpserted = 0;
    if (insertRows.length > 0) {
      const { data: upserted, error } = await supabase
        .from("amazon_orders")
        .upsert(
          insertRows.map((r) => ({
            ...r,
            updated_at: new Date().toISOString(),
          })),
          {
            onConflict: "amazon_order_id,sku,line_index",
            ignoreDuplicates: true,
          }
        )
        .select("id");

      if (error) {
        if (error.code === "42P01") {
          return NextResponse.json(
            {
              error:
                "amazon_orders テーブルが存在しません。docs/amazon_orders_table.sql、docs/migration_amazon_orders_line_index.sql、docs/migration_amazon_orders_drop_order_sku_unique.sql を実行し、(amazon_order_id, sku, line_index) の UNIQUE のみになっているか確認してください。",
            },
            { status: 500 }
          );
        }
        throw error;
      }
      rowsUpserted = Array.isArray(upserted) ? upserted.length : 0;
    }

    let rowsFilled = 0;
    let fillFailures = 0;
    for (const { id, column, value } of fills) {
      // まだ空（null か ''）のときだけ書く。同時に補完・人が入れた値を消さないため
      const { data, error: fillError } = await supabase
        .from("amazon_orders")
        .update({ [column]: value, updated_at: new Date().toISOString() })
        .eq("id", id)
        .or(`${column}.is.null,${column}.eq.`)
        .select("id");
      if (fillError) {
        fillFailures++;
        console.warn(`[fetch-orders] 空欄の補完に失敗 id=${id} ${column}:`, fillError.message);
        continue;
      }
      rowsFilled += data?.length ?? 0;
    }
    if (differenceOrderIds.length > 0) {
      console.warn(`[fetch-orders] 中身が違う注文 ${differenceOrderIds.length}件（書いていません）:`, differenceOrderIds.slice(0, 20));
    }

    return NextResponse.json({
      ok: true,
      message: `注文データを取得しました。新しい行 ${rowsUpserted}、埋めた所 ${rowsFilled}、中身が違う注文 ${differenceOrderIds.length}（書いていません）${fillFailures > 0 ? `、補完の失敗 ${fillFailures}` : ""}`,
      ordersFetched: allOrders.length,
      orderItemsProcessed: rows.length,
      rowsUpserted,
      rowsFilled,
      ordersWithDifferences: differenceOrderIds.length,
      differenceOrderIds: differenceOrderIds.slice(0, 20),
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "注文の取得・保存に失敗しました。";
    console.error("[fetch-orders]", e);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
