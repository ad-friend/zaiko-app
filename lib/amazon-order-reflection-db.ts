// @ts-ignore Node type stripping
import { planReflection } from "./amazon-order-reflection.ts";
// @ts-ignore Node type stripping
import { buildLocalJanLookupMaps, resolveJanFromLocalMaps } from "./amazon-order-local-jan.ts";
type DB = any;
async function readAll(make: () => any) { const rows: any[] = []; for (let offset = 0;; offset += 100) { const { data, error } = await make().range(offset, offset + 99); if (error) throw error; rows.push(...(data ?? [])); if ((data ?? []).length < 100) return rows; } }
export async function runReflection(db: DB, { mode, guardFrom, deadline }: { mode: "影" | "入れる"; guardFrom: string; deadline: number }) {
  const counts: Record<string, number> = {}, salesChannels: Record<string, number> = {}; let remaining = 0, failures = 0; const failureSamples: string[] = [];
  const { data: targets, error } = await db.rpc("amazon_order_reflection_targets", { p_limit: 200 }); if (error) throw error;
  const list = targets ?? [];
  for (let i = 0; i < list.length; i++) {
    if (Date.now() >= deadline) { remaining = list.length - i; break; }
    const target = list[i];
    try {
      const { data: head, error: headError } = await db.from("amazon_order_heads").select("order_id,order_status,sales_channel,ordered_at,amazon_updated_at,seen_at").eq("order_id", target.order_id).single(); if (headError) throw headError;
      if (Date.parse(head.amazon_updated_at) !== Date.parse(target.amazon_updated_at)) { counts["写しが更新中"] = (counts["写しが更新中"] ?? 0) + 1; continue; }
      const items = await readAll(() => db.from("amazon_order_head_items").select("order_id,order_item_id,sku,quantity,asin,condition_type").eq("order_id", target.order_id).order("order_item_id"));
      const existingRows = await readAll(() => db.from("amazon_orders").select("id,amazon_order_id,sku,line_index,quantity,jan_code,asin,reconciliation_status").eq("amazon_order_id", target.order_id).order("id"));
      const maps = await buildLocalJanLookupMaps(db, items.map(x => x.asin ?? ""), items.map(x => x.sku ?? ""));
      const plan = planReflection({ head, items, existingRows, guardFrom, janOf: (sku, asin) => resolveJanFromLocalMaps(sku, asin, maps.asinToJan, maps.skuToJan) });
      let decision = plan.decision; let reason = plan.reason;
      if (mode === "入れる") {
        if (decision === "入れる" && plan.rows.length) {
          const { error } = await db.from("amazon_orders").upsert(plan.rows.map((r: any) => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: "amazon_order_id,sku,line_index", ignoreDuplicates: true }); if (error) throw error;
          const { count, error: countError } = await db.from("amazon_orders").select("id", { count: "exact", head: true }).eq("amazon_order_id", target.order_id); if (countError) throw countError;
          if (count > plan.rows.length) { decision = "確認が要る"; reason = "二重"; }
        }
        if (decision === "埋める") for (const fill of plan.fills) { const { error } = await db.from("amazon_orders").update({ [fill.column]: fill.value, updated_at: new Date().toISOString() }).eq("id", fill.id).or(`${fill.column}.is.null,${fill.column}.eq.`); if (error) throw error; }
        if (decision === "キャンセル") { const { handleOrderCancellation } = await import("./amazon-cancellation"); const r = await handleOrderCancellation(target.order_id); if (!r.ok) throw new Error(r.message); }
      }
      const status = decision === "確認が要る" && reason ? `${decision}（${reason}）` : decision;
      const patch: any = { reflection_status: mode === "影" ? `影：${status}` : status, reflected_updated_at: target.amazon_updated_at };
      if (existingRows.length && !head.seen_at) patch.seen_at = new Date().toISOString();
      const { error: updateError } = await db.from("amazon_order_heads").update(patch).eq("order_id", target.order_id).eq("amazon_updated_at", target.amazon_updated_at); if (updateError) throw updateError;
      counts[decision] = (counts[decision] ?? 0) + 1; const channel = String(head.sales_channel ?? "（空）"); salesChannels[channel] = (salesChannels[channel] ?? 0) + 1;
    } catch (e: any) { failures++; if (failureSamples.length < 3) failureSamples.push(`${target.order_id}: ${String(e?.code ?? "")} ${String(e?.message ?? e)}`.slice(0, 200)); }
  }
  return { counts, remaining, failures, failureSamples, salesChannels };
}

