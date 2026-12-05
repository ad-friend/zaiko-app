import { resolveOrderJan, type Condition, type Mapping, type OrderLine, type SkuMapping } from "./sellable-stock";
import { normalizeOrderCondition, normalizeStockCondition } from "./amazon-condition-match";

type Row = Record<string, string | number | null | undefined>;
type Input = { heads: Row[]; items: Row[]; orders: Row[]; others: Row[]; stock: Row[]; skuMaster: SkuMapping[]; mappings: Mapping[] };
const value = (v: Row[string]) => v == null || v === "" ? null : String(v);
const key = (...v: string[]) => JSON.stringify(v);

export function buildOrderLines(input: Input): { lines: OrderLine[]; unresolved: { order_id: string; sku: string | null; asin: string | null; reason: string }[]; noCountJans: { jan_code: string; reason: string }[] } {
  const lines: OrderLine[] = [], unresolved: { order_id: string; sku: string | null; asin: string | null; reason: string }[] = [], noCountJans: { jan_code: string; reason: string }[] = [];
  const linked = new Map<string, number>();
  for (const s of input.stock) {
    const c = normalizeStockCondition(value(s.condition_type));
    if (value(s.parent_item_id) || !c || !value(s.order_id) || !value(s.jan_code)) continue;
    const k = key(String(s.order_id), String(s.jan_code), c);
    linked.set(k, (linked.get(k) ?? 0) + 1);
  }
  const add = (id: string, jan: string, condition: Condition, required: number, review = false) => lines.push({ order_id: id, jan_code: jan, condition, required, linked: linked.get(key(id, jan, condition)) ?? 0, needs_review: review });
  const missing = (id: string, sku: string | null, asin: string | null) => unresolved.push({ order_id: id, sku, asin, reason: "JAN に結べない" });
  const flag = (jan: string, reason: string) => { if (!noCountJans.some(x => x.jan_code === jan && x.reason === reason)) noCountJans.push({ jan_code: jan, reason }); };
  const headIds = new Set(input.heads.map(h => String(h.order_id ?? "")));
  for (const head of input.heads) {
    if (["CANCELLED", "UNFULFILLABLE"].includes(String(head.order_status))) continue;
    const id = String(head.order_id ?? "");
    const groups = new Map<string, Row[]>();
    for (const item of input.items.filter(x => String(x.order_id ?? "") === id)) {
      const sku = String(item.sku ?? ""); groups.set(sku, [...(groups.get(sku) ?? []), item]);
    }
    for (const [sku, items] of groups) {
      const existing = input.orders.filter(x => String(x.amazon_order_id ?? "") === id && String(x.sku ?? "") === sku);
      const qty = (rows: Row[]) => rows.reduce((n, x) => n + Number(x.quantity ?? 0), 0);
      const needed = Math.max(0, qty(items) - qty(existing.filter(x => x.reconciliation_status === "returned")) - qty(existing.filter(x => x.reconciliation_status !== "returned" && x.reconciliation_status !== "canceled")));
      const item = items[0], asin = value(item.asin), condition: Condition | null = item.condition_type === "新品" ? "new" : item.condition_type === "中古" ? "used" : null;
      const parts = (condition ? [condition] : ["new", "used"] as Condition[]).flatMap(c => resolveOrderJan(sku, asin, c, input.skuMaster, input.mappings));
      if (!parts.length) { if (needed > 0 || head.reflection_reason === "同じ時刻で中身が違う") missing(id, value(item.sku), asin); continue; }
      if (!condition) for (const part of parts) flag(part.jan_code, "注文の新品中古が不明");
      if (head.reflection_reason === "同じ時刻で中身が違う") for (const part of parts) flag(part.jan_code, "同じ時刻で中身が違う注文");
      if (condition && needed > 0) for (const part of parts) add(id, part.jan_code, condition, needed * part.quantity);
    }
  }
  const pending = (row: Row, id: string) => {
    if (!["pending", "manual_required"].includes(String(row.reconciliation_status))) return;
    const sku = value(row.sku), jan = value(row.jan_code), condition = normalizeOrderCondition(value(row.condition_id));
    const parts = jan ? [{ jan_code: jan, quantity: 1 }] : input.skuMaster.filter(x => sku && x.sku === sku && x.jan_code && x.quantity > 0);
    if (!parts.length) { missing(id, sku, null); return; }
    if (!condition) { for (const p of parts) flag(p.jan_code, "注文の新品中古が不明"); return; }
    for (const p of parts) add(id, p.jan_code, condition, Number(row.quantity ?? 0) * p.quantity, row.reconciliation_status === "manual_required");
  };
  for (const row of input.orders) { const id = String(row.amazon_order_id ?? ""); if (!headIds.has(id)) pending(row, id); }
  for (const row of input.others) pending(row, String(row.order_id ?? ""));
  return { lines, unresolved, noCountJans };
}

