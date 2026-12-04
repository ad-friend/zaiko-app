import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

type Row = { id: number; posted_date: string; stock_id: number | null; status: string | null; amazon_order_id: string; sku: string; transaction_type: string; amount_type: string; amount: number };
function harness(rows: Row[] = [], failures: string[] = [], missingStatus = false) {
  const calls: { ops: [string, ...unknown[]][] }[] = [];
  const supabase = { from() {
    const ops: [string, ...unknown[]][] = []; calls.push({ ops });
    const chain: Record<string, unknown> = {};
    for (const op of ["select", "is", "or", "order", "lte"]) chain[op] = (...args: unknown[]) => { ops.push([op, ...args]); return chain; };
    chain.limit = async (limit: number) => {
      ops.push(["limit", limit]);
      const failure = failures.shift();
      if (failure) return { data: null, error: { code: failure, message: "secret database message" } };
      const select = String(ops[0][1]);
      if (missingStatus && select.includes("status")) return { data: null, error: { code: "42703", message: "column status missing" } };
      const filter = String(ops.find(o => o[0] === "or")?.[1] ?? "");
      const match = /posted_date\.lt\."([^"]+)",and\(posted_date\.eq\."[^"]+",id\.lt\.(\d+)\)/.exec(filter);
      const lte = ops.find(o => o[0] === "lte"); if (match) assert.deepEqual(lte, ["lte", "posted_date", match[1]]);
      const data = rows.filter(r => r.stock_id === null && (!lte || r.posted_date <= String(lte[2])) && (!select.includes("status") || r.status === null || r.status !== "reconciled") && (!match || r.posted_date < match[1] || (r.posted_date === match[1] && r.id < Number(match[2])))).sort((a,b) => b.posted_date.localeCompare(a.posted_date) || b.id-a.id).slice(0,limit);
      return { data, error: null };
    };
    return chain;
  }};
  const imports: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (body: unknown, options?: { status: number }) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/supabase": { supabase },
    "@/lib/pending-finance-group-kind": { classifyPendingFinanceGroup: () => "order", getRepresentativeTransactionType: () => "Refund", isAdjustmentLike: () => false },
    "@/lib/amazon-principal-tax-quad": { isPrincipalTaxOffsetQuad: () => false },
    "@/lib/amazon-refund-offset-like": { isRefundLikeRow: () => true },
    "@/lib/refund-qty-from-details": { computeSuggestedRefundQty: () => 0 },
    "@/lib/amazon-pending-finance-internal-note": { internalNoteSummaryForGroup: () => null },
  };
  const exports: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = ts.transpileModule(fs.readFileSync("app/api/amazon/pending-finances/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, require: (name: string) => imports[name], console, setTimeout, Promise, JSON });
  return { route: exports, calls };
}
function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({ id: i + 1, posted_date: i < 1200 ? "2026-10-10T00:00:00Z" : "2026-10-09T00:00:00Z", stock_id: null, status: i % 2 ? null : "pending", amazon_order_id: String(i), sku: "sku", transaction_type: "Refund", amount_type: "Charge", amount: 1 }));
}
for (const count of [0, 1000, 1001, 2500]) test(`${count} 行を境界を越えて取得`, async () => {
  const rows = makeRows(count); const h = harness([...rows, { ...makeRows(1)[0], id: 9000, stock_id: 1 }, { ...makeRows(1)[0], id: 9001, status: "reconciled" }]);
  const result = await h.route.GET(); assert.equal(result.status, 200);
  const actual = Array.from(result.body as { raw_details: Row[] }[], g => g.raw_details[0].id);
  const expected = rows.sort((a,b) => b.posted_date.localeCompare(a.posted_date) || b.id-a.id).map(r => r.id);
  // Match the existing group sort after the requested database ordering.
  const dates = new Map(rows.map(r => [r.id, r.posted_date])); expected.sort((a,b) => dates.get(b)! > dates.get(a)! ? 1 : -1); assert.deepEqual(actual, expected); assert.equal(new Set(actual).size, count);
  for (const { ops } of h.calls) {
    assert.equal(JSON.stringify(ops.filter(o => o[0] === "order")), JSON.stringify([["order", "posted_date", { ascending: false }], ["order", "id", { ascending: false }]]));
    assert.equal(JSON.stringify(ops.find(o => o[0] === "is")), JSON.stringify(["is", "stock_id", null]));
    const filter = String(ops.find(o => o[0] === "or")?.[1]); assert.match(filter, /status\.is\.null,status\.neq\.reconciled/);
    if (filter.includes("posted_date.lt")) assert.match(filter, /^and\(or\(status\.is\.null,status\.neq\.reconciled\),or\(/);
  }
});
test("57014 を一度再試行して成功", async () => { const h = harness(makeRows(1), ["57014"]); assert.equal((await h.route.GET()).status, 200); assert.equal(h.calls.length, 2); });
test("57014 が続くと安全なエラー", async () => { const h = harness([], ["57014", "57014"]); const old = console.error; console.error = () => {}; try { const r = await h.route.GET(); assert.equal(r.status, 500); assert.match(r.body.error, /時間切れ.*57014/); assert.doesNotMatch(r.body.error, /secret/); assert.equal(r.body.code, "57014"); } finally { console.error = old; } });
test("status がない場合は従来の列切り替え", async () => { const h = harness(makeRows(1), [], true); const r = await h.route.GET(); assert.equal(r.status, 200); assert.equal(h.calls.length, 4); assert.ok(!String(h.calls[3].ops[0][1]).includes("status")); });
