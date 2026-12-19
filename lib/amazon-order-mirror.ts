// 本番接続を差し替え、処理順を試験できる。
// @ts-ignore Node の型除去試験用。
import { planInitial, planWindow, planDaily, advanceAfterRun } from "./amazon-order-mirror-plan.ts";
// @ts-ignore
import { createSpClient, searchOrdersPage, toMirrorRows } from "./amazon-orders-v2026.ts";
// @ts-ignore
import { loadMirrorConditions, resolveMirrorCondition } from "./amazon-order-mirror-condition.ts";
import { randomUUID } from "node:crypto";

async function createMirrorWriter() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("写しのサーバー設定が不足しています");
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) } });
}
const validToken = (issued: string | undefined, now: number) => { const age = now - Date.parse(issued ?? ""); return Number.isFinite(age) && age >= 0 && age < 86400000; };
type Dependencies = { db: any; sp: any; now: () => number; owner: () => string; search: typeof searchOrdersPage; conditions: typeof loadMirrorConditions };
export async function runOrdersMirror(overrides: Partial<Dependencies> = {}, manualWindow?: { start: string; end: string }) {
  const now = overrides.now ?? Date.now;
  const started = now();
  const db = overrides.db ?? await createMirrorWriter();
  const owner = (overrides.owner ?? randomUUID)();
  const rpc = async (name: string, args: object) => { const { data, error } = await db.rpc(name, args); if (error) throw new Error(`${name} に失敗しました`); return data; };
  const locked = await rpc("amazon_order_mirror_try_lock", { p_owner: owner, p_ttl_seconds: 600 });
  const metrics: Record<string, any> = { orders: 0, items: 0, saved: { "新しく写した": 0, "更新した": 0, "古いので無視": 0, "同じ": 0, "同じ時刻で中身が違う": 0 }, conditions: { "注文": 0, "出品の表": 0, "FBA在庫": 0, "不明": 0 }, w: null, mode: "", missed: 0 };
  const savedOrderIds: string[] = []; let dailyCompletedDate: string | null = null;
  const result = (message: string) => ({ savedOrderIds, dailyCompletedDate, fetched: metrics.orders as number, summary: `注文の写し: ${message} / 注文 ${metrics.orders}件・明細 ${metrics.items}件・不明 ${metrics.conditions["不明"]}件・新規 ${metrics.saved["新しく写した"]}件・W ${metrics.w ?? "なし"}${metrics.mode === "daily" ? `・拾えていなかった数 ${metrics.missed}件` : ""}`, metrics });
  if (!locked) return result("ほかの回が動いている");
  try {
    const { data, error } = await db.from("amazon_order_mirror_state").select("key,value").in("key", ["w", "daily", "initial"]);
    if (error) throw new Error("写しの処理に失敗しました");
    const states: Record<string, any> = {}; for (const row of data ?? []) states[row.key] = row.value ?? {};
    let w = states.w ?? { w: null }; let daily = states.daily ?? {}; let initial = states.initial ?? {}; dailyCompletedDate = daily.completedDate ?? null;
    metrics.w = w.w ?? null;
    const set = async (key: string, value: any) => await rpc("amazon_order_mirror_set_state", { p_owner: owner, p_key: key, p_value: value }) === true;
    let mode: string, window: { start: string; end: string }, token: string | null, date: string | undefined;
    if (manualWindow) { mode = "manual"; window = manualWindow; token = null; }
    else if (!w.w) {
      mode = "initial"; const plan = planInitial(initial.startedAt ?? new Date(started));
      initial = { ...initial, startedAt: plan.startedAt }; window = { start: plan.start, end: plan.end }; token = initial.token ?? null;
      if (token && !validToken(initial.tokenIssuedAt, started)) token = null;
      if (!await set("initial", { ...initial, token })) throw new Error("鍵を失ったため中止");
    } else {
      const day = daily.window ? { ...daily.window, date: daily.date } : planDaily(daily, new Date(started));
      if (day) { mode = "daily"; window = { start: day.start, end: day.end }; date = day.date; token = daily.token ?? null;
        if (token && !validToken(daily.tokenIssuedAt, started)) { token = null; daily.missed = 0; }
        metrics.missed = daily.window ? (daily.missed ?? 0) : 0;
        daily = { ...daily, window, date, token, missed: metrics.missed }; if (!await set("daily", daily)) throw new Error("鍵を失ったため中止");
      } else { mode = "window"; const plan = planWindow(w, new Date(started)); if (plan.type !== "window") throw new Error("写しの処理に失敗しました");
        window = plan.window; token = plan.token; w = { ...w, window, token }; if (!await set("w", w)) throw new Error("鍵を失ったため中止"); }
    }
    metrics.mode = mode;
    const sp = overrides.sp ?? createSpClient(); const search = overrides.search ?? searchOrdersPage; const conditions = overrides.conditions ?? loadMirrorConditions;
    for (let page = 0; manualWindow || page < 5; page++) {
      if (page > 0 && now() - started >= 240000) return result("時間上限・続きあり");
      const query: Record<string, unknown> = (mode === "initial" || mode === "manual") ? { createdAfter: window.start, createdBefore: window.end, ...(mode === "initial" ? { fulfillmentStatuses: planInitial(initial.startedAt).statuses.join(",") } : {}) } : { lastUpdatedAfter: window.start, lastUpdatedBefore: window.end };
      if (token) query.paginationToken = token;
      let response;
      try { response = await search(sp, query); } catch (e: any) {
        if (!manualWindow && token && [400, 410].includes(e?.statusCode)) { const key = mode === "window" ? "w" : mode; const state = mode === "window" ? w : mode === "daily" ? daily : initial; await set(key, { ...state, token: null, tokenIssuedAt: null, ...(mode === "daily" ? { missed: 0 } : {}) }); }
        throw e;
      }
      if (response.throttled) throw new Error("注文の取得が制限されました (HTTP 429)");
      const rows = response.orders.map(toMirrorRows); metrics.orders += rows.length;
      const skus = rows.flatMap((r: any) => r.items.filter((i: any) => !(r.order.fulfillment_channel === "MERCHANT" && ["NEW", "USED", "COLLECTIBLE", "REFURBISHED"].includes(i.condition_value))).map((i: any) => i.sku).filter(Boolean));
      const lookup = await conditions(db, sp, skus);
      for (const row of rows) {
        for (const item of row.items) { const resolved = resolveMirrorCondition(row.order.fulfillment_channel, item.condition_value, lookup.listings.get(item.sku) ?? null, lookup.inventory.get(item.sku) ?? []);
          item.condition_type = resolved.condition; item.condition_source = resolved.source; item.condition_estimated = resolved.estimated; item.condition_decided_at = new Date(now()).toISOString(); metrics.items++; metrics.conditions[resolved.source]++; }
        const saved = await rpc("amazon_order_mirror_save", { p_owner: owner, p_order: row.order, p_items: row.items });
        if (saved === "鍵を失った") throw new Error("鍵を失ったため中止");
        if (!(saved in metrics.saved)) throw new Error("写しの処理に失敗しました"); metrics.saved[saved]++; savedOrderIds.push(row.order.order_id);
        if (mode === "daily" && (saved === "新しく写した" || saved === "更新した")) metrics.missed++;
      }
      token = response.nextToken;
      if (!token) {
        if (mode === "manual") return result("??");
        if (mode === "initial") { w = { w: planInitial(initial.startedAt).completedW }; if (!await set("w", w)) throw new Error("鍵を失ったため中止"); metrics.w = w.w; }
        else if (mode === "daily") { if (!await set("daily", { completedDate: date, window: null, token: null, missed: metrics.missed })) throw new Error("鍵を失ったため中止"); dailyCompletedDate = date ?? null; }
        else { w = advanceAfterRun(w, { type: "complete" }); if (!await set("w", w)) throw new Error("鍵を失ったため中止"); metrics.w = w.w; }
        return result("完了");
      }
      if (mode === "manual") continue;
      const tokenIssuedAt = new Date(now()).toISOString();
      if (mode === "initial") { initial = { ...initial, token, tokenIssuedAt }; if (!await set("initial", initial)) throw new Error("鍵を失ったため中止"); }
      else if (mode === "daily") { daily = { ...daily, token, tokenIssuedAt, missed: metrics.missed }; if (!await set("daily", daily)) throw new Error("鍵を失ったため中止"); }
      else { w = advanceAfterRun(w, { type: "continue", window, token, tokenIssuedAt }); if (!await set("w", w)) throw new Error("鍵を失ったため中止"); }
    }
    return result("5ページ・続きあり");
  } finally { await rpc("amazon_order_mirror_release", { p_owner: owner }); }
}


