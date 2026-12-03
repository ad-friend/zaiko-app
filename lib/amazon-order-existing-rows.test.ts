import assert from "node:assert/strict";
import { test } from "node:test";
import { readExistingOrderRows, formatOrderFetchError } from "./amazon-order-existing-rows";
import type { ExistingOrderRow } from "./amazon-order-fetch-merge";

const row: ExistingOrderRow = { id: "00000000-0000-4000-8000-000000000001", amazon_order_id: "A", sku: "sku", line_index: 0, quantity: 1, jan_code: null, asin: null };
type Result = { data: ExistingOrderRow[] | null; count: number | null; error: unknown };
function fake(results: Result[]) {
  const calls: string[][] = [];
  const client = { from(table: "amazon_orders") {
    assert.equal(table, "amazon_orders");
    return { select(columns: string, options: { count: "exact" }) {
      assert.equal(columns, "id, amazon_order_id, sku, line_index, quantity, jan_code, asin");
      assert.deepEqual(options, { count: "exact" });
      return { in(column: "amazon_order_id", values: string[]) {
        assert.equal(column, "amazon_order_id"); calls.push(values);
        return { async limit(count: number) { assert.equal(count, 1000); return results[calls.length - 1]; } };
      } };
    } };
  } };
  return { client, calls };
}
const ok = (data: ExistingOrderRow[]): Result => ({ data, count: data.length, error: null });

test("250 orders are read in three batches and all rows are returned", async () => {
  const db = fake([ok([row]), ok([{ ...row, amazon_order_id: "B" }]), ok([row])]);
  const ids = Array.from({ length: 250 }, (_, i) => String(i));
  assert.deepEqual(await readExistingOrderRows(db.client, ids), [row, { ...row, amazon_order_id: "B" }, row]);
  assert.deepEqual(db.calls, [ids.slice(0, 100), ids.slice(100, 200), ids.slice(200)]);
});
test("database error stops reading and is rethrown unchanged", async () => {
  const error = { code: "22P02", message: "bad uuid" };
  const db = fake([{ data: null, count: null, error }]);
  await assert.rejects(readExistingOrderRows(db.client, Array(101).fill("A")), e => e === error);
  assert.equal(db.calls.length, 1);
});
test("count mismatch and missing count stop reading", async () => {
  for (const count of [2, null]) {
    const db = fake([{ data: [row], count, error: null }]);
    await assert.rejects(readExistingOrderRows(db.client, ["A"]));
  }
});
test("1000 rows stop reading even when count matches", async () => {
  const db = fake([ok(Array(1000).fill(row))]);
  await assert.rejects(readExistingOrderRows(db.client, ["A"]));
});
test("error formatting omits details and hint", () => {
  assert.equal(formatOrderFetchError({ code: "22P02", message: "bad uuid", details: "secret", hint: "secret" }), "DB エラー 22P02: bad uuid");
  assert.equal(formatOrderFetchError(new Error("ordinary")), "ordinary");
  assert.equal(formatOrderFetchError(null), "注文の取得・保存に失敗しました。");
});
