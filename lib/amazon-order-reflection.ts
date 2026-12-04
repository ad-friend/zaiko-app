// @ts-ignore Node type stripping
import { mergeFetchedOrders } from "./amazon-order-fetch-merge.ts";
type Row = any;
export function makeReflectionRows(head: Row, items: Row[], janOf: (sku: string, asin: string | null) => string | null) {
  return [...items].filter(i => Number(i.quantity) > 0).sort((a,b) => String(a.order_item_id) < String(b.order_item_id) ? -1 : String(a.order_item_id) > String(b.order_item_id) ? 1 : 0).map((i, line_index) => ({ amazon_order_id: head.order_id, sku: i.sku, line_index, quantity: Number(i.quantity), asin: i.asin ?? null, condition_id: i.condition_type === "新品" ? "New" : i.condition_type === "中古" ? "Used" : "", jan_code: janOf(i.sku, i.asin), reconciliation_status: "pending" }));
}
export function planReflection({ head, items, existingRows, guardFrom, janOf }: { head: Row; items: Row[]; existingRows: Row[]; guardFrom: string; janOf: (sku: string, asin: string | null) => string | null }) {
  const result = (decision: string, rows: Row[] = [], fills: Row[] = [], reason = "") => ({ decision, rows, fills, reason });
  if (head.order_status === "UNFULFILLABLE" || head.sales_channel !== "Amazon.co.jp") return result("対象外");
  if (["PENDING", "PENDING_AVAILABILITY"].includes(head.order_status)) return result("保留");
  if (head.order_status === "CANCELLED") {
    if (!existingRows.length) return result("何もしない");
    if (existingRows.some(r => r.reconciliation_status === "returned")) return result("確認が要る", [], [], "返品とキャンセル");
    return result(existingRows.some(r => r.reconciliation_status !== "canceled") ? "キャンセル" : "同じ");
  }
  if (!["UNSHIPPED", "PARTIALLY_SHIPPED", "SHIPPED"].includes(head.order_status)) return result("対象外");
  if (!existingRows.length) {
    if (head.seen_at) return result("確認が要る", [], [], "行が消えた");
    if (Date.parse(head.ordered_at) < Date.parse(guardFrom)) return result("確認が要る", [], [], "古い注文");
    if (items.some(i => !String(i.sku ?? "").trim())) return result("確認が要る", [], [], "SKU 空");
    if (items.some(i => i.condition_type === "不明")) return result("確認が要る", [], [], "新品中古が不明");
  }
  const rows = makeReflectionRows(head, items, janOf);
  if (!existingRows.length) return result(rows.length ? "入れる" : "何もしない", rows);
  const merged = mergeFetchedOrders(rows, existingRows);
  if (merged.differenceOrderIds.length || (!rows.length && existingRows.length)) return result("確認が要る", [], [], "数量・行の違い");
  return result(merged.fills.length ? "埋める" : "同じ", [], merged.fills);
}

