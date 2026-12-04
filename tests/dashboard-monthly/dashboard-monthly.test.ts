import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function harness(rows: { id: number; posted_date: string; amount: number; amount_type: string }[] = [], failure: unknown = null) {
  const calls: { table: string; ops: [string, ...unknown[]][] }[] = [];
  let active = 0, maxActive = 0;
  const supabase = { from(table: string) {
    const ops: [string, ...unknown[]][] = []; const call = { table, ops }; calls.push(call);
    const chain: Record<string, unknown> = {};
    for (const op of ["select", "gte", "lt", "order", "not", "or", "in"]) chain[op] = (...args: unknown[]) => { ops.push([op, ...args]); return chain; };
    chain.range = async (from: number, to: number) => {
      ops.push(["range", from, to]); active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 1)); active--;
      if (table === "sales_transactions" && failure) {
        if (failure instanceof Error) throw failure;
        return { data: null, error: failure };
      }
      const data = table === "sales_transactions" ? rows.filter(r => r.posted_date >= String(ops.find(o => o[0] === "gte")?.[2]) && r.posted_date < String(ops.find(o => o[0] === "lt")?.[2])).sort((a,b) => a.posted_date.localeCompare(b.posted_date) || a.id-b.id).slice(from,to+1) : [];
      return { data, error: null };
    };
    return chain;
  }};
  function load(file: string, imports: Record<string, unknown>) {
    const exports: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(code, { exports, require: (name: string) => { if (!(name in imports)) throw new Error(name); return imports[name]; }, Error, Date, Intl, Set, Map, Number, String, Array, Promise, console });
    return exports;
  }
  const agg = load("lib/dashboard-aggregates.ts", { "@/lib/supabase": { supabase }, "@/lib/inbound-stock-status": { INBOUND_FILTER_SALABLE_FOR_ALLOCATION: "x", isInventoryExitExcluded: () => false }, "@/lib/inventory-assembly": {}, "@/lib/amazon-principal-tax-quad": { isSalesPrincipalRow: () => false, isSalesTaxRow: () => false } });
  const route = load("app/api/dashboard/monthly/route.ts", { "next/server": { NextResponse: { json: (body: unknown, options?: { status: number }) => ({ body, status: options?.status ?? 200 }) } }, "@/lib/dashboard-aggregates": agg });
  return { agg, route, calls, maxActive: () => maxActive };
}
const period = { label: "2026年10月", startIso: "2026-09-30T15:00:00.000Z", endExclusiveIso: "2026-10-31T15:00:00.000Z", dateStart: "2026-10-01", dateEndExclusive: "2026-11-01" };
for (const count of [1001, 1000, 0]) test(`売上 ${count} 行のページ境界と条件`, async () => {
  const rows = Array.from({length: count}, (_, i) => ({ id: count-i, posted_date: "2026-10-10T00:00:00.000Z", amount: i+1, amount_type: "Sell" }));
  const h = harness(rows); const result = await h.agg.sumSalesTransactionsByPostedDate(period);
  assert.equal(result.salesTotal, rows.reduce((sum, r) => sum+r.amount, 0)); assert.equal(result.netDeposit, result.salesTotal); assert.equal(result.consumptionTax, 0);
  for (const {ops} of h.calls) {
    assert.equal(JSON.stringify(ops.slice(0,5)), JSON.stringify([["select", "amount, amount_type, amount_description, transaction_type"], ["gte", "posted_date", period.startIso], ["lt", "posted_date", period.endExclusiveIso], ["order", "posted_date", {ascending:true}], ["order", "id", {ascending:true}]]));
  }
  assert.equal(h.calls.length, count >= 1000 ? 2 : 1);
});
test("月も月内の5つも同時に読まない（1本ずつ）", async () => {
  const h = harness(); const periods = h.agg.listMonthPeriods("2026-10", "2026-11");
  const result = await h.agg.aggregateMonthlyDashboardRows(periods); assert.equal(result.length, 2); assert.equal(h.maxActive(), 1);
  const salesIndices = h.calls.map((c,i) => c.table === "sales_transactions" ? i : -1).filter(i => i >= 0);
  assert.equal(salesIndices.length, 2); assert.ok(salesIndices[1] >= 6);
});
test("57014 は月と読み取りと時間切れを返し DB の文を隠す", async () => {
  const failure = { code: "57014", message: "secret DB message", details: "secret details" }; const h = harness([], failure);
  const original = console.error; let logged: unknown; console.error = (...args: unknown[]) => { logged = args[1]; };
  try { const response = await h.route.GET({ nextUrl: new URL("https://offline.invalid/?from=2026-10&to=2026-10") });
    assert.equal(response.status, 500); assert.match(response.body.error, /2026年10月.*売上.*57014.*時間切れ/); assert.doesNotMatch(response.body.error, /secret/); assert.equal((logged as Error).cause, failure);
  } finally { console.error = original; }
});
test("JavaScript Error は従来どおり message を返す", async () => {
  const h = harness([], new Error("ordinary JS error")); const original = console.error; console.error = () => {};
  try { const response = await h.route.GET({ nextUrl: new URL("https://offline.invalid/?from=2026-10&to=2026-10") }); assert.equal(response.status, 500); assert.equal(response.body.error, "ordinary JS error"); } finally { console.error = original; }
});
