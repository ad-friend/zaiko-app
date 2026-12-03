import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { resolveMirrorCondition as resolve } from "../../lib/amazon-order-mirror-condition.ts";

test("自己発送の注文を優先し、空なら出品表を使う", () => {
  assert.deepEqual(resolve("MERCHANT", "NEW", "Used", []), { condition: "新品", source: "注文", estimated: false });
  assert.equal(resolve("MERCHANT", "USED", "New", []).condition, "中古");
  assert.equal(resolve("MERCHANT", null, "Used", ["NewItem"]).source, "出品の表");
});
test("FBA 在庫は出品表にない時だけ、単一の値を推定に使う", () => {
  assert.equal(resolve("AMAZON", null, null, ["NewItem"]).condition, "新品");
  for (const value of ["UsedLikeNew", "UsedVeryGood", "UsedGood", "UsedAcceptable", "CollectibleLikeNew", "Refurbished"]) {
    assert.deepEqual(resolve("AMAZON", null, null, [value]), { condition: "中古", source: "FBA在庫", estimated: true });
  }
  assert.equal(resolve("AMAZON", null, null, []).condition, "不明");
  assert.equal(resolve("AMAZON", null, null, ["NewItem", "NewItem"]).condition, "不明");
});

// @ts-ignore Node の試験で直接 TypeScript を読む。
import { planWindow, advanceAfterRun, planDaily, planInitial } from "../../lib/amazon-order-mirror-plan.ts";

test("固定範囲を完了したときだけ W を進める", () => {
  const state = { w: "2026-12-03T10:00:00.000Z" };
  const plan = planWindow(state, "2026-12-03T10:10:00Z");
  assert.equal(plan.type, "window");
  if (plan.type !== "window") throw new Error();
  assert.deepEqual(plan.window, { start: "2026-12-03T09:45:00.000Z", end: "2026-12-03T10:07:00.000Z" });
  const fixed = { ...state, window: plan.window, token: "page2", tokenIssuedAt: "2026-12-03T10:10:00Z" };
  assert.deepEqual(advanceAfterRun(fixed, { type: "failure" }), fixed);
  assert.deepEqual(advanceAfterRun(fixed, { type: "429" }), fixed);
  assert.deepEqual(advanceAfterRun(fixed, { type: "complete" }), { w: "2026-12-03T10:07:00.000Z", window: null, token: null, tokenIssuedAt: null });
  const continued = advanceAfterRun({ ...state, window: plan.window }, { type: "continue", window: plan.window, token: "page6", tokenIssuedAt: "2026-12-03T10:10:00Z" });
  assert.deepEqual(planWindow(continued, "2026-12-03T10:15:00Z"), { type: "window", window: plan.window, token: "page6" });
  assert.deepEqual(planWindow(continued, "2026-12-04T10:10:00Z"), { type: "window", window: plan.window, token: null });
});
test("2日停止後は最大24時間ずつ進める", () => {
  const first = planWindow({ w: "2026-12-01T10:00:00Z" }, "2026-12-03T10:10:00Z");
  if (first.type !== "window") throw new Error();
  assert.deepEqual(first.window, { start: "2026-12-01T09:45:00.000Z", end: "2026-12-02T09:45:00.000Z" });
  const state = advanceAfterRun({ w: "2026-12-01T10:00:00Z", window: first.window }, { type: "complete" });
  const second = planWindow(state, "2026-12-03T10:10:00Z");
  if (second.type !== "window") throw new Error();
  assert.deepEqual(second.window, { start: "2026-12-02T09:30:00.000Z", end: "2026-12-03T09:30:00.000Z" });
});
test("毎日の判定は日本時間の6時30分を使う", () => {
  assert.equal(planDaily({}, "2026-12-02T21:29:00Z"), null);
  assert.deepEqual(planDaily({}, "2026-12-02T21:30:00Z"), { date: "2026-12-03", start: "2026-11-30T21:27:00.000Z", end: "2026-12-02T21:27:00.000Z" });
  assert.equal(planDaily({ completedDate: "2026-12-03" }, "2026-12-03T00:00:00Z"), null);
  assert.equal(planDaily({ completedDate: "2026-12-03" }, "2026-12-03T15:00:00Z"), null);
  assert.equal(planDaily({ completedDate: "2026-12-03" }, "2026-12-03T21:30:00Z")?.date, "2026-12-04");
});
test("初回の90日間と完了後の W", () => {
  assert.deepEqual(planInitial("2026-12-03T10:00:00Z"), { startedAt: "2026-12-03T10:00:00.000Z", start: "2026-09-04T10:00:00.000Z", end: "2026-12-03T09:57:00.000Z", statuses: ["PENDING", "PENDING_AVAILABILITY", "UNSHIPPED", "PARTIALLY_SHIPPED"], completedW: "2026-12-03T09:45:00.000Z" });
  assert.equal(planWindow({ w: null }, "2026-12-03T10:00:00Z").type, "initial");
});

// @ts-ignore Node の試験で直接 TypeScript を読む。
import { toMirrorRows, searchOrdersPage } from "../../lib/amazon-orders-v2026.ts";
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { loadMirrorConditions } from "../../lib/amazon-order-mirror-condition.ts";
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { runOrdersMirror } from "../../lib/amazon-order-mirror.ts";
const sample = { orderId: "o", createdTime: "2026-12-01T00:00:00Z", lastUpdatedTime: "2026-12-02T00:00:00Z", fulfillment: { fulfilledBy: "AMAZON", fulfillmentStatus: "CANCELLED" }, buyer: { name: "secret" }, orderItems: [{ orderItemId: "i1", quantityOrdered: 0, product: { sellerSku: "a", asin: "x", title: "secret" } }, { orderItemId: "i2", quantityOrdered: 2, fulfillment: { quantityUnfulfilled: 1 }, product: { sellerSku: "b" } }] };
test("必要項目だけを写しキャンセルと複数明細を保持", () => {
  const rows = toMirrorRows(sample); assert.equal(rows.items.length, 2); assert.equal(rows.items[0].quantity, 0); assert.equal(rows.items[0].condition_source, "不明"); assert.equal(rows.items[1].quantity_unshipped, 1); assert.doesNotMatch(JSON.stringify(rows), /secret|buyer|title/);
});
test("注文検索の GET と 429", async () => {
  let request: any; const sp = { callAPI: async (r: any) => { request = r; return { statusCode: 429 }; } };
  assert.equal((await searchOrdersPage(sp, { createdAfter: "date" })).throttled, true); assert.equal(request.method, "GET"); assert.equal(request.query.includedData, "FULFILLMENT");
});
test("表にない SKU だけを 50 件ずつ FBA 在庫へ渡す", async () => {
  const calls: any[] = []; const db = { from: () => ({ select: () => ({ in: async () => ({ data: [{ sku: "known", condition_id: "New" }], error: null }) }) }) };
  const sp = { callAPI: async (q: any) => { calls.push(q); return { statusCode: 200, body: JSON.stringify({ payload: { inventorySummaries: [{ sellerSku: "missing0", condition: "UsedGood" }] } }) }; } };
  const result = await loadMirrorConditions(db, sp, ["known", ...Array.from({ length: 51 }, (_, i) => `missing${i}`)]);
  assert.equal(calls.length, 2); assert.ok(!calls[0].query.sellerSkus.includes("known")); assert.equal(calls[0].query.sellerSkus.split(",").length, 50); assert.equal(result.inventory.get("missing0")?.[0], "UsedGood");
});
function harness(state: Record<string, any>, options: { lock?: boolean; failSet?: number; failSave?: boolean } = {}) {
  const writes: any[] = []; let sets = 0; let released = 0;
  const db = { from: () => ({ select: () => ({ in: async () => ({ data: Object.entries(state).map(([key, value]) => ({ key, value })), error: null }) }) }), rpc: async (name: string, args: any) => {
    if (name.endsWith("try_lock")) return { data: options.lock !== false }; if (name.endsWith("release")) { released++; return { data: null }; }
    if (name.endsWith("set_state")) { sets++; if (sets === options.failSet) return { data: false }; state[args.p_key] = structuredClone(args.p_value); writes.push([args.p_key, structuredClone(args.p_value)]); return { data: true }; }
    if (name.endsWith("save")) return options.failSave ? { error: { message: "failure" } } : { data: "新しく写した" }; throw new Error(name);
  } };
  return { db, writes, released: () => released, deps: { db, sp: {}, now: () => Date.parse("2026-12-03T00:00:00Z"), owner: () => "owner", conditions: async () => ({ listings: new Map(), inventory: new Map() }) } };
}
test("鍵が取れなければ何もしない", async () => { const h = harness({}, { lock: false }); const r = await runOrdersMirror(h.deps); assert.match(r.summary, /ほかの回/); assert.equal(h.writes.length, 0); assert.equal(h.released(), 0); });
test("初回は開始日時を固定してから読み W を保存", async () => { const state: any = {}; const h = harness(state); const r = await runOrdersMirror({ ...h.deps, search: async (_sp: any, q: any) => { assert.equal(state.initial.startedAt, "2026-12-03T00:00:00.000Z"); assert.ok(q.createdAfter); assert.equal(q.createdBefore, "2026-12-02T23:57:00.000Z"); return { orders: [sample], nextToken: null, throttled: false }; } }); assert.equal(state.w.w, "2026-12-02T23:45:00.000Z"); assert.equal(r.metrics.items, 2); assert.equal(h.released(), 1); });
test("5ページで続きの印を保存し W はそのまま", async () => { const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { completedDate: "2026-12-03" } }; const h = harness(state); let n = 0; const r = await runOrdersMirror({ ...h.deps, search: async () => ({ orders: [], nextToken: `t${++n}`, throttled: false }) }); assert.equal(n, 5); assert.equal(state.w.token, "t5"); assert.equal(state.w.w, "2026-12-02T23:00:00Z"); assert.match(r.summary, /続き/); });
test("2ページ目の失敗では W を進めない", async () => { const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { completedDate: "2026-12-03" } }; const h = harness(state); let n = 0; await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => { if (++n === 2) throw new Error("failed"); return { orders: [], nextToken: "t", throttled: false }; } })); assert.equal(state.w.w, "2026-12-02T23:00:00Z"); });
test("429 と保存失敗では W を進めない", async () => { for (const failSave of [false, true]) { const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { completedDate: "2026-12-03" } }; const h = harness(state, { failSave }); await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => ({ orders: failSave ? [sample] : [], nextToken: null, throttled: !failSave }) })); assert.equal(state.w.w, "2026-12-02T23:00:00Z"); } });
test("状態更新が false なら取得せず停止", async () => { const h = harness({}, { failSet: 1 }); let called = false; await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => { called = true; return { orders: [], nextToken: null, throttled: false }; } }), /鍵を失った/); assert.equal(called, false); assert.equal(h.released(), 1); });
test("240秒では次ページに進まない", async () => { const state: any = {}; const h = harness(state); let clock = Date.parse("2026-12-03T00:00:00Z"), calls = 0; const r = await runOrdersMirror({ ...h.deps, now: () => clock, search: async () => { calls++; clock += 240000; return { orders: [], nextToken: "t", throttled: false }; } }); assert.equal(calls, 1); assert.equal(state.initial.token, "t"); assert.match(r.summary, /時間上限/); });
test("毎日の続きは固定範囲を使い W を動かさない", async () => { const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { date: "2026-12-03", window: { start: "a", end: "b" }, token: "t", tokenIssuedAt: "2026-12-02T23:59:00Z" } }; const h = harness(state); const r = await runOrdersMirror({ ...h.deps, search: async (_sp: any, q: any) => { assert.equal(q.lastUpdatedAfter, "a"); assert.equal(q.paginationToken, "t"); return { orders: [sample], nextToken: null, throttled: false }; } }); assert.equal(state.w.w, "2026-12-02T23:00:00Z"); assert.equal(state.daily.completedDate, "2026-12-03"); assert.equal(r.metrics.missed, 1); });


test("save rejects lost lock", async () => {
  const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { completedDate: "2026-12-03" } }; const h = harness(state);
  const rpc = h.db.rpc; h.db.rpc = async (name: string, args: any) => name.endsWith("save") ? (assert.equal(args.p_owner, "owner"), { data: "鍵を失った" }) : rpc(name, args);
  await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => ({ orders: [sample], nextToken: null, throttled: false }) }), /鍵を失った/); assert.equal(state.w.w, "2026-12-02T23:00:00Z");
});
test("clock anomaly stops search", async () => {
  for (const state of [{ w: { w: "2026-12-03T00:00:00Z" }, daily: { completedDate: "2026-12-03" } }, { w: { w: "2026-12-02T23:00:00Z", window: { start: "2026-12-02T23:10:00Z", end: "2026-12-02T23:10:00Z" } }, daily: { completedDate: "2026-12-03" } }]) {
    const h = harness(state); let called = false; const original = state.w.w;
    await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => { called = true; return { orders: [], nextToken: null, throttled: false }; } }), /時計の異常/); assert.equal(called, false); assert.equal(state.w.w, original);
  }
});
test("future tokens are discarded", async () => {
  const future = "2026-12-03T00:01:00Z", window = { start: "2026-12-01T00:00:00Z", end: "2026-12-02T23:30:00Z" };
  for (const state of [{ initial: { startedAt: "2026-12-02T00:00:00Z", token: "future", tokenIssuedAt: future } }, { w: { w: "2026-12-02T23:00:00Z" }, daily: { window, date: "2026-12-03", token: "future", tokenIssuedAt: future, missed: 7 } }, { w: { w: "2026-12-02T23:00:00Z", window, token: "future", tokenIssuedAt: future }, daily: { completedDate: "2026-12-03" } }]) {
    const h = harness(state); await runOrdersMirror({ ...h.deps, search: async (_sp: any, q: any) => { assert.equal(q.paginationToken, undefined); return { orders: [], nextToken: null, throttled: false }; } });
  }
});
test("daily total and expiry reset", async () => {
  const state: any = { w: { w: "2026-12-02T23:00:00Z" } }; const h = harness(state); let calls = 0;
  await runOrdersMirror({ ...h.deps, search: async () => ({ orders: ++calls === 1 ? [sample] : [], nextToken: "t", throttled: false }) });
  assert.equal(state.daily.missed, 1);
  const r = await runOrdersMirror({ ...h.deps, search: async () => ({ orders: [sample], nextToken: null, throttled: false }) }); assert.equal(r.metrics.missed, 2); assert.match(r.summary, /2/);
  state.daily = { window: { start: "a", end: "b" }, date: "2026-12-03", token: "old", tokenIssuedAt: "2026-12-01T00:00:00Z", missed: 9 };
  const reset = await runOrdersMirror({ ...h.deps, search: async (_sp: any, q: any) => { assert.equal(q.paginationToken, undefined); return { orders: [], nextToken: null, throttled: false }; } }); assert.equal(reset.metrics.missed, 0);
});
test("missing items fail", async () => {
  for (const value of [undefined, [], null, {}]) { const state: any = { w: { w: "2026-12-02T23:00:00Z" }, daily: { completedDate: "2026-12-03" } }; const h = harness(state); let saved = false; const rpc = h.db.rpc;
    h.db.rpc = async (name: string, args: any) => { if (name.endsWith("save")) saved = true; return rpc(name, args); };
    await assert.rejects(runOrdersMirror({ ...h.deps, search: async () => ({ orders: [{ ...sample, orderItems: value }], nextToken: null, throttled: false }) }), /明細/); assert.equal(saved, false); assert.equal(state.w.w, "2026-12-02T23:00:00Z");
  }
});
