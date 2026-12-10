import { strict as assert } from "node:assert";
import { test } from "node:test";
// @ts-expect-error Node type stripping
import { fetchKanriFba } from "./sellable-stock-read.ts";

const env = { KANRI_FBA_URL: "https://example.invalid", KANRI_ACCESS_CLIENT_ID: "id", KANRI_ACCESS_CLIENT_SECRET: "secret", KANRI_READONLY_KEY: "key" };

test("02 の応答を取得する", async () => {
  const result = await fetchKanriFba({ env, fetch: async (_url, init) => {
    assert.equal(init?.cache, "no-store");
    assert.deepEqual(init?.headers, { "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "secret", Authorization: "Bearer key" });
    return new Response('{"status":"ok"}', { status: 200 });
  } });
  assert.deepEqual(result, { ok: true, data: { status: "ok" } });
});

test("設定不足、401、JSON 不正は理由付きで失敗する", async () => {
  assert.equal((await fetchKanriFba({ env: {} })).ok, false);
  assert.equal((await fetchKanriFba({ env, fetch: async () => new Response("", { status: 401 }) })).ok, false);
  assert.equal((await fetchKanriFba({ env, fetch: async () => new Response("invalid") })).ok, false);
});


// @ts-expect-error Node type stripping
import { buildSellableStock } from "./sellable-stock-read.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

type FakeRow = Record<string, unknown>;
function fakeDb(tables: Record<string, FakeRow[]>, failPage = false) {
  const calls: string[] = [], writes: string[] = [];
  const db = { from(table: string) {
    calls.push(table);
    let rows = [...(tables[table] ?? [])], last = 0;
    const query = {
      select() { return query; },
      eq(key: string, value: unknown) { rows = rows.filter(x => x[key] === value); return query; },
      in(key: string, values: unknown[]) { rows = rows.filter(x => values.includes(x[key])); return query; },
      is(key: string, value: unknown) { rows = rows.filter(x => (x[key] ?? null) === value); return query; },
      not(key: string, _op: string, value: unknown) { rows = rows.filter(x => (x[key] ?? null) !== value); return query; },
      gt(key: string, value: number) { rows = rows.filter(x => Number(x[key]) > value); return query; },
      order() { return query; }, limit(n: number) { last = n; return query; },
      range(start: number, end: number) { return Promise.resolve(failPage && table === "amazon_order_heads" && start === 1000 ? { data: null, error: new Error("secret") } : { data: rows.slice(start, end + 1), error: null }); },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: rows.slice(0, last), error: null }).then(resolve); },
      insert() { writes.push("insert"); }, update() { writes.push("update"); }, upsert() { writes.push("upsert"); }, delete() { writes.push("delete"); },
    };
    return query;
  }, rpc() { writes.push("rpc"); } };
  return { db: db as unknown as SupabaseClient, calls, writes };
}
const now = "2026-01-01T00:00:00Z";
const fba = { version: 1, status: "ok", fetched_at: now, items: [], unmatched: [], not_listed: [], mappings: [] };
const base = () => ({
  amazon_order_mirror_state: [{ key: "initial", value: { startedAt: now } }, { key: "w", value: {} }],
  cron_jobs: [{ job_key: "orders_mirror_poll", status: "success", finished_at: now }],
  inbound_items: [{ id: 1, jan_code: "J", condition_type: "new", parent_item_id: null, order_id: null, settled_at: null, exit_type: null, item_kind: "product", stock_status: null }],
});
const fetchOk: typeof fetch = async () => new Response(JSON.stringify(fba));

test("DB を注文から在庫の順に読み、書き込まない", async () => {
  const fake = fakeDb(base());
  const result = await buildSellableStock({ db: fake.db, env, fetch: fetchOk, now });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.rows[0].sellable, 1);
  assert.ok(fake.calls.indexOf("sku_mappings") < fake.calls.indexOf("inbound_items"));
  assert.deepEqual(fake.writes, []);
});

test("途中ページ失敗と initial 不在は失敗する", async () => {
  const tables = { ...base(), amazon_order_heads: Array.from({ length: 1000 }, (_, i) => ({ order_id: String(i) })) };
  const failed = await buildSellableStock({ db: fakeDb(tables, true).db, env, fetch: fetchOk, now });
  assert.deepEqual(failed, { ok: false, reason: "DB の読み取りに失敗しました" });
  const missing = await buildSellableStock({ db: fakeDb({ ...base(), amazon_order_mirror_state: [] }).db, env, fetch: fetchOk, now });
  assert.equal(missing.ok, false);
});

test("w 不在と 02 失敗でも DB を読み、取得できずにする", async () => {
  const fake = fakeDb({ ...base(), amazon_order_mirror_state: [{ key: "initial", value: { startedAt: now } }] });
  const result = await buildSellableStock({ db: fake.db, env: {}, now });
  assert.ok(fake.calls.includes("inbound_items"));
  assert.ok(result.ok && result.rows[0].status === "取得できず");
});

test("区分不明の JAN は数なし、JAN 不明の注文は参考", async () => {
  const tables = { ...base(), other_orders: [
    { id: 1, order_id: "A", jan_code: "J", quantity: 1, condition_id: null, reconciliation_status: "pending" },
    { id: 2, order_id: "B", sku: "unknown", quantity: 1, condition_id: null, reconciliation_status: "pending" },
  ] };
  const result = await buildSellableStock({ db: fakeDb(tables).db, env, fetch: fetchOk, now });
  assert.ok(result.ok);
  if (result.ok) { assert.equal(result.rows[0].status, "数なし"); assert.equal(result.rows[0].sellable, null); assert.ok(result.rows[0].reason); assert.equal(result.reference, true); assert.equal(result.unresolved_count, 1); }
});


test("監視情報は商品マスタ用だけに付き、通常の読み取り結果と売れる数は変わらない", async () => {
  const watch = { ok: true, last_success_at: now, items: [] };
  const fetchWatch: typeof fetch = async () => new Response(JSON.stringify({ ...fba, watch }));
  const options = { db: fakeDb(base()).db, env, now };
  const original = await buildSellableStock({ ...options, fetch: fetchOk });
  const readonly = await buildSellableStock({ ...options, fetch: fetchWatch });
  const display = await buildSellableStock({ ...options, fetch: fetchWatch, includeWatch: true });
  assert.deepEqual(readonly, original);
  assert.ok(display.ok);
  if (display.ok) {
    const { watch: receivedWatch, ...rest } = display;
    assert.deepEqual(receivedWatch, watch);
    assert.deepEqual(rest, original);
  }
});
