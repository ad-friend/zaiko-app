import assert from "node:assert/strict";
import { mergeFetchedOrders, type FetchOrderRow, type ExistingOrderRow } from "./amazon-order-fetch-merge";

const row: FetchOrderRow = { amazon_order_id: "A", sku: "sku", line_index: 0, quantity: 1, condition_id: "New", reconciliation_status: "pending", jan_code: "123", asin: "asin" };
const old: ExistingOrderRow = { id: "00000000-0000-4000-8000-000000000001", amazon_order_id: "A", sku: "sku", line_index: 0, quantity: 1, jan_code: "123", asin: "asin" };
const empty = { insertRows: [], fills: [], differenceOrderIds: [] };
assert.deepEqual(mergeFetchedOrders([row], []), { insertRows: [row], fills: [], differenceOrderIds: [] });
assert.deepEqual(mergeFetchedOrders([row], [old]), empty);
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, jan_code: null }]), { ...empty, fills: [{ id: "00000000-0000-4000-8000-000000000001", column: "jan_code", value: "123" }] });
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, jan_code: "existing" }]), empty);
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, jan_code: "" }]), { ...empty, fills: [{ id: "00000000-0000-4000-8000-000000000001", column: "jan_code", value: "123" }] });
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, condition_id: "Used" } as ExistingOrderRow]), empty);
assert.deepEqual(mergeFetchedOrders([{ ...row, quantity: 2 }], [old]), { ...empty, differenceOrderIds: ["A"] });
assert.deepEqual(mergeFetchedOrders([row, { ...row, sku: "another", line_index: 1 }], [old]), { ...empty, differenceOrderIds: ["A"] });
assert.deepEqual(mergeFetchedOrders([{ ...row, quantity: 2 }], [old, { ...old, id: "00000000-0000-4000-8000-000000000002", line_index: 1 }]), { ...empty, differenceOrderIds: ["A"] });
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, sku: "UNKNOWN" }]), { ...empty, differenceOrderIds: ["A"] });
assert.deepEqual(mergeFetchedOrders([row, { ...row, line_index: 1 }], [{ ...old, jan_code: null }, { ...old, id: "00000000-0000-4000-8000-000000000002", line_index: 1, jan_code: null }]), empty);
for (const reconciliation_status of ["reconciled", "manual_required", "canceled"]) assert.deepEqual(mergeFetchedOrders([row], [{ ...old, reconciliation_status } as ExistingOrderRow]), empty);
assert.deepEqual(mergeFetchedOrders([{ ...row, jan_code: null }], [{ ...old, jan_code: null }]), empty);
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, asin: null }]), { ...empty, fills: [{ id: "00000000-0000-4000-8000-000000000001", column: "asin", value: "asin" }] });
assert.deepEqual(mergeFetchedOrders([row], [{ ...old, amazon_order_id: "B", jan_code: null }]), { insertRows: [row], fills: [], differenceOrderIds: [] });
assert.deepEqual(mergeFetchedOrders([{ ...row, quantity: 2 }], [{ ...old, jan_code: null }]), { ...empty, differenceOrderIds: ["A"] });
// 同じ SKU が2行ある注文でも、1行だけの SKU（B）は当たる行が決まるので埋める。2行ある SKU（sku）は埋めない
assert.deepEqual(mergeFetchedOrders([row, { ...row, line_index: 1 }, { ...row, sku: "B", line_index: 2, jan_code: "456" }], [{ ...old, jan_code: null }, { ...old, id: "00000000-0000-4000-8000-000000000002", line_index: 1, jan_code: null }, { ...old, id: "00000000-0000-4000-8000-000000000003", sku: "B", line_index: 2, jan_code: null }]), { ...empty, fills: [{ id: "00000000-0000-4000-8000-000000000003", column: "jan_code", value: "456" }] });
console.log("注文取り込みの比較テストが成功しました。");
