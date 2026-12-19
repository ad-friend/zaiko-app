import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync("app/api/amazon/fetch-orders/route.ts", "utf8");
function harness(mode: string) {
  const writes: string[] = [];
  const row = { amazon_order_id: "test", sku: "sku", line_index: 0, quantity: 1, condition_id: "New", reconciliation_status: "pending", jan_code: null, asin: null };
  const supabase = { from(table: string) { return { upsert() { writes.push(table); return { select: async () => ({ data: [{ id: 1 }], error: null }) }; } }; } };
  class FakeSp { async callAPI(req: { operation: string }) { return req.operation === "getOrders" ? { Orders: [{ AmazonOrderId: "test" }] } : { OrderItems: [{ SellerSKU: "sku", QuantityOrdered: 1 }] }; } }
  const exports: { GET?: (req: { url: string }) => Promise<{ status: number; body: any }> } = {};
  const modules: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (body: unknown, opts?: { status?: number }) => ({ body, status: opts?.status ?? 200 }) } },
    "@/lib/amazon-order-reflection-config": { REFLECTION_MODE: mode },
    "@/lib/supabase": { supabase },
    "@/lib/amazon-order-fetch-merge": { mergeFetchedOrders: () => ({ insertRows: [row], fills: [], differenceOrderIds: [] }) },
    "@/lib/amazon-order-existing-rows": { readExistingOrderRows: async () => [], formatOrderFetchError: String },
    "@/lib/amazon-cancellation": { handleOrderCancellation: async () => { throw new Error("unexpected cancellation"); } },
    "@/lib/amazon-order-local-jan": { buildLocalJanLookupMaps: async () => ({}), resolveJanFromLocalMaps: () => null },
    "@/lib/amazon-orders-query": { buildOrdersDateQuery: () => ({}) },
    "@/lib/amazon-order-item-quantity": { amazonOrderItemQuantity: (n: number) => n },
    "amazon-sp-api": FakeSp,
  };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports, URL, Date, Set, console, setTimeout: (fn: () => void) => fn(),
    process: { env: { SP_API_CLIENT_ID: "fake", SP_API_CLIENT_SECRET: "fake", SP_API_REFRESH_TOKEN: "fake", SP_API_AWS_ACCESS_KEY: "fake", SP_API_AWS_SECRET_KEY: "fake" } },
    require: (name: string) => { if (!(name in modules)) throw new Error(`Unexpected import: ${name}`); return modules[name]; },
  });
  return { run: () => exports.GET!({ url: "https://offline.invalid/api/amazon/fetch-orders" }), writes };
}
test("影では従来どおり amazon_orders に書く", async () => {
  const h = harness("影"); const response = await h.run();
  assert.equal(response.status, 200); assert.equal(response.body.rowsUpserted, 1); assert.deepEqual(h.writes, ["amazon_orders"]);
});
test("入れるでは書かずに 409 を返す", async () => {
  const h = harness("入れる"); const response = await h.run();
  assert.equal(response.status, 409); assert.equal(response.body.error, "切替済み：注文は新しい窓口の写しから入ります"); assert.equal(h.writes.length, 0);
});
