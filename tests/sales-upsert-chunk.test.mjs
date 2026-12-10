import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

// 偽の DB：upsert の1回の件数と、保存された idempotency_key を覚える
const db = new Map();
const upsertSizes = [];
let dropKey = null; // 漏れを作る試験用：この key は保存しない
const fake = {
  from(table) {
    assert.equal(table, "sales_transactions");
    return {
      upsert(rows) {
        upsertSizes.push(rows.length);
        const keys = rows.map((r) => r.idempotency_key);
        assert.equal(new Set(keys).size, keys.length, "1回の upsert の中に同じ key が無い");
        for (const r of rows) if (r.idempotency_key !== dropKey) db.set(r.idempotency_key, r);
        return { select: async () => ({ data: rows.map((_, i) => ({ id: i })), error: null }) };
      },
      select() {
        return {
          in: async (_col, keys) => ({
            data: keys.filter((k) => db.has(k)).map((k) => ({ idempotency_key: k })),
            error: null,
          }),
        };
      },
    };
  },
};
mock.module(pathToFileURL(path.resolve("lib/supabase.ts")).href, { namedExports: { supabase: fake } });
const { upsertSalesTransactionRows } = await import("../lib/amazon-financial-events.ts");

function rows(n, dupEvery = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = dupEvery && i % dupEvery === 1 ? i - 1 : i; // 同じ中身の行＝同じ key
    out.push({
      amazon_order_id: `250-0000000-${String(k).padStart(7, "0")}`,
      sku: "SKU1", transaction_type: "Order", amount_type: "Charge", amount_description: "Principal",
      amount: 1000 + k, posted_date: "2026-12-09T00:00:00Z", amazon_event_hash: `h${k}`,
    });
  }
  return out;
}

test("1回の書き込みは100件以下・全件そろえば漏れ0", async () => {
  db.clear(); upsertSizes.length = 0; dropKey = null;
  const r = await upsertSalesTransactionRows(rows(1234));
  assert.ok(Math.max(...upsertSizes) <= 100);
  assert.equal(db.size, 1234);
  assert.equal(r.verifyExpected, 1234);
  assert.equal(r.verifyFound, 1234);
  assert.equal(r.verifyMissing, 0);
});

test("同じ key の行が混ざっても、保存される key の集合は前（500件ずつ）と同じ", async () => {
  db.clear(); upsertSizes.length = 0; dropKey = null;
  const r = await upsertSalesTransactionRows(rows(1000, 2));
  assert.equal(db.size, 500);
  assert.equal(r.verifyMissing, 0);
});

test("保存されなかった行があれば verifyMissing に数が出る（止めない）", async () => {
  db.clear(); upsertSizes.length = 0;
  const all = rows(300);
  // 1件目の key を求めるため一度書いて、その key を落とす
  await upsertSalesTransactionRows(all.slice(0, 1));
  dropKey = [...db.keys()][0]; db.clear();
  const r = await upsertSalesTransactionRows(all);
  assert.equal(r.verifyExpected, 300);
  assert.equal(r.verifyMissing, 1);
});
