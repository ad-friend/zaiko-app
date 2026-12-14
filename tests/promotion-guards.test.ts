// M-03 v223：割引（amount_type=Promotion）の行が消込・返金に混ざらないことの試験
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

type Row = Record<string, unknown>;

/** sales_transactions / inbound_items を配列で持つ小さな偽 DB（この試験で使う絞り込みだけ） */
function fakeDb(tables: Record<string, Row[]>) {
  const log: { table: string; op: string; ids: unknown[]; patch?: Row }[] = [];
  const rpcCalls: unknown[] = [];
  function matchOr(row: Row, expr: string): boolean {
    if (expr === "amount_type.is.null,amount_type.neq.Promotion") return row.amount_type == null || row.amount_type !== "Promotion";
    if (expr.startsWith("and(stock_status")) return row.stock_status == null || row.stock_status === "available";
    throw new Error("試験で想定していない or: " + expr);
  }
  const supabase = {
    rpc: async (name: string, args: unknown) => { rpcCalls.push({ name, args }); return { data: {}, error: null }; },
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let mode: "select" | "update" = "select";
      let patch: Row = {};
      let single = false;
      let limit = Infinity;
      const run = () => {
        const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, limit);
        if (mode === "update") {
          for (const r of rows) Object.assign(r, patch);
          log.push({ table, op: "update", ids: rows.map((r) => r.id), patch });
          return { data: rows, error: null };
        }
        log.push({ table, op: "select", ids: rows.map((r) => r.id) });
        if (single) return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "not found" } };
        return { data: rows, error: null };
      };
      const chain: Record<string, unknown> = {
        select: () => chain,
        update: (p: Row) => { mode = "update"; patch = p; return chain; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return chain; },
        neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return chain; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return chain; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return chain; },
        or: (expr: string) => { filters.push((r) => matchOr(r, expr)); return chain; },
        limit: (n: number) => { limit = n; return chain; },
        single: () => { single = true; return chain; },
        maybeSingle: () => { single = true; return chain; },
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return chain;
    },
  };
  return { supabase, log, rpcCalls };
}

function loadRoute(file: string, imports: Record<string, unknown>) {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  vm.runInNewContext(code, { exports, require: (n: string) => { if (!(n in imports)) throw new Error("想定外の import: " + n); return imports[n]; }, console, setTimeout, Promise, JSON, Number, String, Math, Array, Object, Set, Map });
  return exports;
}
const nextServer = { NextResponse: { json: (body: unknown, o?: { status?: number }) => ({ body, status: o?.status ?? 200 }) } };
const req = (body: unknown) => ({ json: async () => body });

// ---------- 返金と在庫戻し（STEP5 の最後の処理）
function refundRelease(rows: Row[]) {
  const db = fakeDb({ sales_transactions: rows });
  const marked: unknown[] = [];
  const route = loadRoute("app/api/amazon/manual-finance-refund-release/route.ts", {
    "next/server": nextServer,
    "@/lib/supabase": { supabase: db.supabase },
    "@/lib/amazon-sales-tx-mark-reconciled": { markSalesTransactionsReconciled: async (ids: unknown) => { marked.push(ids); } },
  });
  return { route, db, marked };
}
const refundRow = { id: 1, amazon_order_id: "A", transaction_type: "Refund", amount_type: "Charge", amount: -1000, stock_id: null, status: null };
const promoRow = { id: 2, amazon_order_id: "A", transaction_type: "Refund", amount_type: "Promotion", amount: 100, stock_id: null, status: "reconciled" };

test("返金と在庫戻し：割引の行が混ざれば RPC も消込も呼ばず 400", async () => {
  for (const qty of [0, 1]) {
    const h = refundRelease([{ ...refundRow }, { ...promoRow }]);
    const r = await h.route.POST(req({ salesTransactionIds: [1, 2], refund_qty: qty, dispositions: { new: qty } }));
    assert.equal(r.status, 400);
    assert.equal(h.db.rpcCalls.length, 0);
    assert.equal(h.marked.length, 0);
  }
});

test("返金と在庫戻し：割引の行が無ければ今までどおり（0個は消込だけ、1個は RPC）", async () => {
  const h0 = refundRelease([{ ...refundRow }, { ...promoRow }]);
  const r0 = await h0.route.POST(req({ salesTransactionIds: [1], refund_qty: 0 }));
  assert.equal(r0.status, 200);
  assert.equal(JSON.stringify(h0.marked), "[[1]]");
  assert.equal(h0.db.rpcCalls.length, 0);
  const h1 = refundRelease([{ ...refundRow }, { ...promoRow }]);
  await h1.route.POST(req({ salesTransactionIds: [1], refund_qty: 1, dispositions: { new: 1 } }));
  assert.equal(h1.db.rpcCalls.length, 1);
  assert.equal(JSON.stringify((h1.db.rpcCalls[0] as { args: { p_sales_transaction_ids: number[] } }).args.p_sales_transaction_ids), "[1]");
});

// ---------- 手動の本消込
function manualReconcile(sales: Row[]) {
  const inbound: Row[] = [{ id: 50, jan_code: "4900000000000", effective_unit_price: 700, settled_at: null, exit_type: null, parent_item_id: null, stock_status: "available", order_id: null }];
  const db = fakeDb({ sales_transactions: sales, inbound_items: inbound });
  const route = loadRoute("app/api/amazon/manual-reconcile-order/route.ts", {
    "next/server": nextServer,
    "@/lib/supabase": { supabase: db.supabase },
    "@/lib/settlement-posted-date": { earliestPostedDateIso: (rs: { posted_date: string }[]) => rs.map((r) => r.posted_date).sort()[0] ?? null },
    "@/lib/inventory-assembly": { fetchDescendantIds: async () => [], sumSubtreeCostForRoot: async (_: number, c: number) => c },
  });
  return { route, sales, inbound };
}
const orderRows = (withPromo: boolean): Row[] => [
  { id: 10, amazon_order_id: "B", transaction_type: "Order", amount_type: "Charge", amount: 3000, posted_date: "2026-12-05T00:00:00Z", stock_id: null, status: null },
  { id: 11, amazon_order_id: "B", transaction_type: "Order", amount_type: "Fee", amount: -450, posted_date: "2026-12-05T00:00:00Z", stock_id: null, status: null },
  ...(withPromo ? [
    // わざと早い日付・別の日付の割引を混ぜる（決済日が動かないことを見る）
    { id: 12, amazon_order_id: "B", transaction_type: "Order", amount_type: "Promotion", amount: -300, posted_date: "2026-11-01T00:00:00Z", stock_id: null, status: "reconciled" },
    { id: 13, amazon_order_id: "B", transaction_type: "Refund", amount_type: "Promotion", amount: 300, posted_date: "2026-12-20T00:00:00Z", stock_id: null, status: "reconciled" },
  ] : []),
];

test("手動の本消込：割引の行を混ぜても、決済日・結ぶ在庫・付く行が同じ", async () => {
  const a = manualReconcile(orderRows(false));
  const b = manualReconcile(orderRows(true));
  const ra = await a.route.POST(req({ groupId: "B", stockId: 50 }));
  const rb = await b.route.POST(req({ groupId: "B", stockId: 50 }));
  assert.equal(ra.status, rb.status);
  assert.deepEqual(a.inbound, b.inbound); // settled_at・order_id が同じ
  assert.equal(b.inbound[0].settled_at, "2026-12-05T00:00:00Z");
  const linked = (rs: Row[]) => rs.filter((r) => r.stock_id != null).map((r) => [r.id, r.stock_id, r.unit_cost]);
  assert.deepEqual(linked(a.sales), linked(b.sales));
  // 割引の行は在庫に付かず、状態もそのまま
  assert.deepEqual(b.sales.filter((r) => r.amount_type === "Promotion").map((r) => [r.stock_id, r.status]), [[null, "reconciled"], [null, "reconciled"]]);
});

// ---------- STEP4・STEP5・相殺：消込済みの行を拾わない（割引の行は取り込みのとき消込済みで入る）
test("STEP4・STEP5・返金の相殺は、消込済み（reconciled）の行を拾わない形のまま", () => {
  const step4 = fs.readFileSync("app/api/amazon/reconcile-sales/route.ts", "utf8");
  assert.match(step4, /\.is\("stock_id", null\)\s*\.or\("status\.is\.null,status\.neq\.reconciled"\)/);
  const step5 = fs.readFileSync("app/api/amazon/pending-finances/route.ts", "utf8");
  assert.match(step5, /status\.is\.null,status\.neq\.reconciled/);
  const offset = fs.readFileSync("app/api/amazon/manual-finance-refund-offset/route.ts", "utf8");
  assert.match(offset, /String\(r\.status \?\? ""\)\.trim\(\) !== "reconciled"/);
});
