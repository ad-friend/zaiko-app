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

test("異なる JAN の紐づけ済み在庫を注文待ちから引く", () => {
  const x = base(); x.items[0].quantity = 1;
  x.stock = [{ order_id: "o", jan_code: "B", condition_type: "新品" }];
  const line = buildOrderLines(x).lines[0];
  assert.equal(line.linked, 1); assert.equal(line.required - line.linked, 0);
});
test("全行で同じ JAN を優先し、余りを行順に配分する", () => {
  const x = base(); x.items[0].quantity = 1;
  x.skuMaster = [{ sku: "s", jan_code: "C", quantity: 1 }, { sku: "s", jan_code: "A", quantity: 1 }];
  x.stock = [{ order_id: "o", jan_code: "A", condition_type: "新品" }, { order_id: "o", jan_code: "B", condition_type: "新品" }];
  assert.deepEqual(buildOrderLines(x).lines.map(l => [l.jan_code, l.linked]), [["C", 1], ["A", 1]]);
});
test("必要数を超える在庫は数えず、同じ JAN の複数行にも重複配分しない", () => {
  const x = base(); x.heads = []; x.items = [];
  x.orders = [old("pending"), old("pending")];
  x.stock = Array.from({ length: 3 }, () => ({ order_id: "o", jan_code: "A", condition_type: "新品" }));
  // 行ごとには1個ずつ当て（必要数を超えない）、同じ注文・JAN・区分の組には合計2を入れる（計算側は一番大きい値でまとめるため）。
  assert.deepEqual(buildOrderLines(x).lines.map(l => l.linked), [2, 2]);
});
test("異なる区分や注文の在庫は当てない", () => {
  const x = base(); x.items[0].quantity = 1;
  x.stock = [{ order_id: "o", jan_code: "B", condition_type: "中古" }, { order_id: "other", jan_code: "B", condition_type: "新品" }];
  assert.equal(buildOrderLines(x).lines[0].linked, 0);
});
test("写しにない Amazon 注文とその他の注文も同じ規則で数える", () => {
  const x = base(); x.heads = []; x.items = []; x.orders = [old("pending")];
  x.others = [{ order_id: "other", jan_code: "C", quantity: 1, condition_id: "used", reconciliation_status: "manual_required" }];
  x.stock = [{ order_id: "o", jan_code: "B", condition_type: "新品" }, { order_id: "other", jan_code: "D", condition_type: "中古" }];
  assert.deepEqual(buildOrderLines(x).lines.map(l => l.linked), [1, 1]);
});
test("同一 JAN の必要数を超えた分を別の不足行に当てる", () => {
  const x = base(); x.items[0].quantity = 1;
  x.skuMaster.push({ sku: "s", jan_code: "C", quantity: 1 });
  x.stock = Array.from({ length: 2 }, () => ({ order_id: "o", jan_code: "A", condition_type: "新品" }));
  assert.deepEqual(buildOrderLines(x).lines.map(l => l.linked), [1, 1]);
});
test("同じ注文・同じ JAN の行が2つでも、付いた在庫2個で注文待ちは0（00 12/10）", () => {
  const x = base(); x.heads = []; x.items = [];
  x.orders = [{ amazon_order_id: "O9", sku: "S1", quantity: 1, condition_id: "New", reconciliation_status: "manual_required", jan_code: "A" }, { amazon_order_id: "O9", sku: "S2", quantity: 1, condition_id: "New", reconciliation_status: "manual_required", jan_code: "A" }];
  x.stock = [{ order_id: "O9", jan_code: "A", condition_type: "新品", parent_item_id: null }, { order_id: "O9", jan_code: "B", condition_type: "新品", parent_item_id: null }];
  const lines = buildOrderLines(x).lines; assert.equal(lines.length, 2); assert.deepEqual(lines.map(l => l.linked), [2, 2]);
});
