import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

const db = new Map();
const calls = [];
const supabase = { from() { return {
  upsert(rows, options) {
    calls.push({ rows, options });
    for (const row of rows) if (!options.ignoreDuplicates || !db.has(row.idempotency_key)) db.set(row.idempotency_key, { ...db.get(row.idempotency_key), ...row });
    return { select: async () => ({ data: rows.map(() => ({ id: 1 })), error: null }) };
  },
  select() { return { in: async (_column, keys) => ({ data: keys.filter((key) => db.has(key)).map((idempotency_key) => ({ idempotency_key })), error: null }) }; },
}; } };
mock.module(pathToFileURL(path.resolve("lib/supabase.ts")).href, { namedExports: { supabase } });
const { financialEventsPayloadToRows, upsertSalesTransactionRows } = await import("../lib/amazon-financial-events.ts");
const promotion = (amount) => ({ PromotionType: "Discount", PromotionAmount: { CurrencyAmount: amount } });
const base = { AmazonOrderId: "order", PostedDate: "2026-12-01T00:00:00Z", ShipmentItemList: [
  { SellerSKU: "A", ItemChargeList: [{ ChargeType: "Principal", ChargeAmount: { CurrencyAmount: 1000 } }], PromotionList: [promotion(-100), promotion(-100)] },
  { SellerSKU: "B", PromotionList: [promotion(-50)] },
] };

test("割引は符号・複数件・SKUを保ち、既存行を変えない", () => {
  const without = structuredClone(base); without.ShipmentItemList.forEach((item) => delete item.PromotionList);
  const before = financialEventsPayloadToRows({ ShipmentEventList: [without] });
  const after = financialEventsPayloadToRows({ ShipmentEventList: [base], RefundEventList: [{ ...base, ShipmentItemList: [{ SellerSKU: "A", PromotionAdjustmentList: [promotion(100)] }] }] });
  assert.deepEqual(after.filter((row) => row.amount_type !== "Promotion"), before);
  assert.deepEqual(after.filter((row) => row.amount_type === "Promotion").map((row) => [row.sku, row.amount, row.dedupe_slot]), [["A", -100, 0], ["A", -100, 1], ["B", -50, 0], ["A", 100, 0]]);
});

test("再取得2回で重複せず既存行の状態を上書きしない", async () => {
  db.clear(); calls.length = 0;
  const rows = financialEventsPayloadToRows({ ShipmentEventList: [base] });
  await upsertSalesTransactionRows(rows);
  for (const row of db.values()) row.status = "custom";
  await upsertSalesTransactionRows(rows); await upsertSalesTransactionRows(rows);
  assert.equal(db.size, 4);
  assert.ok([...db.values()].every((row) => row.status === "custom"));
  assert.ok(calls.filter((call) => !call.options.ignoreDuplicates).every((call) => call.rows.every((row) => !("status" in row))));
  assert.ok(calls.filter((call) => call.options.ignoreDuplicates).every((call) => call.rows.every((row) => row.status === "reconciled")));
});
