import assert from "node:assert/strict";
import { test } from "node:test";
import { amazonSalesResponse } from "./amazon-sales-response";
import { AmazonSalesRangeTooLargeError } from "./amazon-sales";
import { isReadonlyApiRequest } from "./readonly-api-auth";
import type { SupabaseClient } from "@supabase/supabase-js";

const path = "/api/readonly/amazon-sales";
const key = "test-readonly";
const client = {} as SupabaseClient;
const createClient = async () => client;
const request = (query = "?from=2026-01-01&to=2026-02-01", authorization: string | null = `Bearer ${key}`, method = "GET") =>
  new Request(`http://localhost${path}${query}`, { method, headers: authorization === null ? {} : { authorization } });

test("認証と既存の入口の許可", async () => {
  process.env.READONLY_API_KEY = key;
  for (const p of [path, "/api/readonly/costs", "/api/readonly/orders-compare", "/api/readonly/sellable-stock"]) {
    assert.equal(await isReadonlyApiRequest(p, "GET", `Bearer ${key}`), true);
    for (const method of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) assert.equal(await isReadonlyApiRequest(p, method, `Bearer ${key}`), false);
    assert.equal(await isReadonlyApiRequest(p, "GET", "Bearer wrong"), false);
  }
  for (const auth of [null, "Bearer wrong"]) {
    const response = await amazonSalesResponse(request(undefined, auth), createClient);
    assert.equal(response.status, 401); assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal((await amazonSalesResponse(request(undefined, `Bearer ${key}`, "POST"), createClient)).status, 401);
});

test("期間、正常、上限と内部エラー", async () => {
  process.env.READONLY_API_KEY = key;
  let calls = 0;
  const read: typeof import("./amazon-sales").readAmazonSales = async (db, from, to) => {
    calls++; assert.equal(db, client); assert.equal(from, "2026-01-01"); assert.equal(to, "2026-02-01");
    return { version: 1, days: [], months: [], refundsByPostedDay: [], refundOrders: [], coverage: { oldest: "2026-01-01", newest: "2026-01-01", missingMonths: [], unlinkedTransactions: 0, unlinkedTransactionsBasis: "", linkedOrders: 0, orders: 0, linkedCostItems: 0, costItems: 0, months: [] } };
  };
  for (const query of ["", "?from=2026-02-30&to=2026-03-01", "?from=2026-02-01&to=2026-01-01", "?from=2024-01-01&to=2025-01-02"]) {
    const response = await amazonSalesResponse(request(query), createClient, read);
    assert.equal(response.status, 400); assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(calls, 0);
  const ok = await amazonSalesResponse(request(), createClient, read);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("cache-control"), "no-store"); assert.equal((await ok.json()).version, 1); assert.equal(calls, 1);
  for (const [error, status, message] of [[new AmazonSalesRangeTooLargeError(), 413, "読み取り行数の上限を超えました。範囲を狭めてください。"], [new Error("private detail"), 500, "データの取得に失敗しました"]] as const) {
    const response = await amazonSalesResponse(request(), createClient, async () => { throw error; });
    assert.equal(response.status, status); assert.equal(response.headers.get("cache-control"), "no-store"); assert.deepEqual(await response.json(), { error: message });
  }
});

