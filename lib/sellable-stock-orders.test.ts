import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrderLines } from "./sellable-stock-orders";
type Input = Parameters<typeof buildOrderLines>[0];
const base = (): Input => ({ heads: [{ order_id: "o", order_status: "PENDING" }], items: [{ order_id: "o", sku: "s", asin: "a", quantity: 2, condition_type: "新品" }], orders: [], others: [], stock: [], skuMaster: [{ sku: "s", jan_code: "A", quantity: 1 }], mappings: [] });
const old = (status: string, quantity = 1) => ({ amazon_order_id: "o", sku: "s", quantity, condition_id: "new", jan_code: "A", reconciliation_status: status });
test("写しだけの数量と既存注文の控除", () => {
  const x = base(); assert.equal(buildOrderLines(x).lines[0].required, 2);
  x.orders = [old("pending")]; x.stock = [{ order_id: "o", jan_code: "A", condition_type: "新品" }];
  const result = buildOrderLines(x); assert.equal(result.lines.length, 1); assert.equal(result.lines[0].required, 2); assert.equal(result.lines[0].linked, 1); // 写し2・行1・在庫1 → 未結び1（計画5の表）
});
test("返品済みを写しから引く", () => { const x = base(); x.items[0].quantity = 3; x.orders = [old("returned"), old("pending")]; assert.equal(buildOrderLines(x).lines[0].required, 2); });
test("除外状態と販売経路", () => { for (const status of ["CANCELLED", "UNFULFILLABLE"]) { const x = base(); x.heads[0].order_status = status; x.orders = [old("pending")]; assert.deepEqual(buildOrderLines(x).lines, []); } const x = base(); x.heads[0].sales_channel = "other"; assert.equal(buildOrderLines(x).lines.length, 1); });
test("セットの数量", () => { const x = base(); x.items[0].quantity = 1; x.skuMaster.push({ sku: "s", jan_code: "B", quantity: 2 }); assert.deepEqual(buildOrderLines(x).lines.map(l => [l.jan_code, l.required]), [["A", 1], ["B", 2]]); });
test("JAN 未解決", () => { const x = base(); x.skuMaster = []; assert.deepEqual(buildOrderLines(x).unresolved, [{ order_id: "o", sku: "s", asin: "a", reason: "JAN に結べない" }]); });
test("区分不明と同時刻の相違", () => { const x = base(); x.items[0].condition_type = "不明"; assert.deepEqual(buildOrderLines(x).noCountJans, [{ jan_code: "A", reason: "注文の新品中古が不明" }]); assert.equal(buildOrderLines(x).lines.length, 0); x.items[0].condition_type = "新品"; x.heads[0].reflection_reason = "同じ時刻で中身が違う"; assert.deepEqual(buildOrderLines(x).noCountJans, [{ jan_code: "A", reason: "同じ時刻で中身が違う注文" }]); });
test("写しにない Amazon 注文と他の注文", () => { const x = base(); x.heads = []; x.items = []; x.orders = [old("pending")]; x.others = [{ order_id: "other", sku: "s", quantity: 2, condition_id: "used", reconciliation_status: "manual_required" }]; const result = buildOrderLines(x); assert.deepEqual(result.lines.map(l => [l.order_id, l.required, l.condition, l.needs_review]), [["o", 1, "new", false], ["other", 2, "used", true]]); });
test("付いた在庫は親だけ数える", () => { const x = base(); x.stock = [{ order_id: "o", jan_code: "A", condition_type: "新品", parent_item_id: null }, { order_id: "o", jan_code: "A", condition_type: "新品", parent_item_id: "parent" }]; assert.equal(buildOrderLines(x).lines[0].linked, 1); });
test("写しと行が同じ・消込済み・在庫1 → 未結び0", () => { const x = base(); x.items[0].quantity = 1; x.orders = [old("reconciled")]; x.stock = [{ order_id: "o", jan_code: "A", condition_type: "新品" }]; const l = buildOrderLines(x).lines[0]; assert.equal(l.required - l.linked, 0); });
