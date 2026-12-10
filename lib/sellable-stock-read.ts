export type KanriFbaResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: string };

/** 02 の鍵や通信エラーの内容を呼び出し元に漏らさない。 */
export async function fetchKanriFba(options: {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
} = {}): Promise<KanriFbaResult> {
  const env = options.env ?? process.env;
  const url = env.KANRI_FBA_URL;
  const clientId = env.KANRI_ACCESS_CLIENT_ID;
  const clientSecret = env.KANRI_ACCESS_CLIENT_SECRET;
  const key = env.KANRI_READONLY_KEY;
  if (!url || !clientId || !clientSecret || !key) return { ok: false, reason: "02 の接続設定が不足しています" };
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers: { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret, Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== 200) return { ok: false, reason: `02 の取得に失敗しました（HTTP ${response.status}）` };
    try {
      const data: unknown = await response.json();
      if (typeof data === "object" && data !== null && "status" in data && data.status === "not_fetched") return { ok: false, reason: "02 のデータは未取得です" };
      return { ok: true, data };
    }
    catch { return { ok: false, reason: "02 の応答が JSON ではありません" }; }
  } catch {
    return { ok: false, reason: "02 に接続できませんでした" };
  }
}


// DB の列・値と主キーは 00 が本番の SQL で確かめる。DB 読み取りは未実装。

import type { SupabaseClient } from "@supabase/supabase-js";
import { readInventoryCostRows } from "./inventory-average-cost";
import { normalizeStockCondition } from "./amazon-condition-match";
import { buildOrderLines } from "./sellable-stock-orders";
import { calculateSellableStock, type Mapping, type SkuMapping, type Stock, type Status } from "./sellable-stock";

// app/api/amazon/return-inspection/route.ts:2 に返品の検品待ちとして記載。
const INSPECTING = "return_inspection";
const chunks = <T,>(a: T[], n: number) => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
type Row = Record<string, string | number | null | undefined>;
// Supabase のクエリビルダーは操作ごとに型が変わる。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function all(make: () => any): Promise<Row[]> {
  const result: Row[] = [];
  for (let offset = 0;; offset += 1000) {
    const { data, error } = await make().range(offset, offset + 999);
    if (error) throw error;
    result.push(...(data ?? []));
    if ((data ?? []).length < 1000) return result;
  }
}

export async function readSellableStockRows(db: SupabaseClient) {
  const initial = await all(() => db.from("amazon_order_mirror_state").select("value").eq("key", "initial"));
  const initialValue = initial[0]?.value as unknown;
  if (!initialValue || typeof initialValue !== "object" || !("startedAt" in initialValue) || !initialValue.startedAt) throw new Error("注文の写しの開始情報がありません");
  const w = await all(() => db.from("amazon_order_mirror_state").select("value").eq("key", "w"));
  // 一番新しい成功の1件だけ読む（5分ごとの記録を全部読まない。00 の直し）
  const latest = await db.from("cron_jobs").select("finished_at").eq("job_key", "orders_mirror_poll").eq("status", "success").order("finished_at", { ascending: false }).limit(1);
  if (latest.error) throw latest.error;
  const jobs = (latest.data ?? []) as Row[];
  const heads = await all(() => db.from("amazon_order_heads").select("order_id,order_status,reflection_reason").order("order_id"));
  const ids = [...new Set(heads.map(x => String(x.order_id ?? "")).filter(Boolean))];
  const items: Row[] = [], orderRows: Row[] = [];
  for (const group of chunks(ids, 100)) items.push(...await all(() => db.from("amazon_order_head_items").select("order_id,order_item_id,sku,asin,quantity,condition_type,condition_source").in("order_id", group).order("order_id").order("order_item_id")));
  for (const group of chunks(ids, 100)) orderRows.push(...await all(() => db.from("amazon_orders").select("id,amazon_order_id,sku,quantity,condition_id,reconciliation_status,jan_code").in("amazon_order_id", group).order("id")));
  orderRows.push(...await all(() => db.from("amazon_orders").select("id,amazon_order_id,sku,quantity,condition_id,reconciliation_status,jan_code").in("reconciliation_status", ["pending", "manual_required"]).order("id")));
  const orders = [...new Map(orderRows.map(x => [x.id, x])).values()];
  const others = await all(() => db.from("other_orders").select("id,order_id,sku,jan_code,quantity,condition_id,reconciliation_status").in("reconciliation_status", ["pending", "manual_required"]).order("id"));
  const skuRows = await all(() => db.from("sku_mappings").select("sku,jan_code,quantity").order("id"));
  const skuMaster: SkuMapping[] = skuRows.map(x => ({ sku: String(x.sku ?? ""), jan_code: String(x.jan_code ?? ""), quantity: Number(x.quantity ?? 0) }));
  const orderIds = [...new Set([...ids, ...orders.map(x => String(x.amazon_order_id ?? "")), ...others.map(x => String(x.order_id ?? ""))].filter(Boolean))];
  const stock: Row[] = [];
  for (const group of chunks(orderIds, 100)) stock.push(...await all(() => db.from("inbound_items").select("order_id,jan_code,condition_type,parent_item_id").in("order_id", group).order("id")));
  const { roots } = await readInventoryCostRows(db);
  const groups = new Map<string, Stock>();
  for (const row of roots) {
    if (row.parent_item_id != null || String(row.item_kind ?? "").trim().toLowerCase() === "part" || row.settled_at || row.exit_type || String(row.order_id ?? "").trim()) continue;
    const jan = String(row.jan_code ?? "").trim(), condition = normalizeStockCondition(row.condition_type), status = String(row.stock_status ?? "").trim().toLowerCase();
    if (!jan || !condition || (status && status !== "available" && status !== INSPECTING)) continue;
    const key = JSON.stringify([jan, condition]);
    const group = groups.get(key) ?? { jan_code: jan, condition, selling: 0, inspecting: 0 };
    if (status === INSPECTING) group.inspecting++; else group.selling++;
    groups.set(key, group);
  }
  return { heads, items, orders, others, stock, skuMaster, stocks: [...groups.values()], mirror: { has_w: w[0]?.value != null, success_at: typeof jobs[0]?.finished_at === "string" ? jobs[0].finished_at : null } };
}

function applyOrderWarnings(result: ReturnType<typeof calculateSellableStock>, warnings: ReturnType<typeof buildOrderLines>) {
  const rows = result.rows.map(row => {
    const reasons = warnings.noCountJans.filter(x => x.jan_code === row.jan_code).map(x => x.reason);
    const states: Status[] = [...row.states];
    if (reasons.length && !states.includes("数なし")) states.push("数なし");
    if (warnings.unresolved.length && !states.includes("参考")) states.push("参考");
    const priority: Status[] = ["取得できず", "古い", "数なし", "FBAの方が多い", "足りない", "参考", "計算できた"];
    if (states.length > 1) { const i = states.indexOf("計算できた"); if (i >= 0) states.splice(i, 1); }
    states.sort((a, b) => priority.indexOf(a) - priority.indexOf(b));
    return { ...row, states, status: states[0], sellable: reasons.length ? null : row.sellable, reason: reasons.length && states[0] === "数なし" ? reasons.join("、") : row.reason };
  });
  return { ...result, rows, reference: result.reference || warnings.unresolved.length > 0, unresolved_count: warnings.unresolved.length, unresolved: warnings.unresolved, noCountJans: warnings.noCountJans };
}

export async function buildSellableStock(options: { db: SupabaseClient; fetch?: typeof fetch; env?: Record<string, string | undefined>; now?: string; includeWatch?: boolean }) {
  const fba = await fetchKanriFba({ fetch: options.fetch, env: options.env });
  try {
    const data = await readSellableStockRows(options.db);
    const value = fba.ok ? fba.data : null;
    const mappings = value && typeof value === "object" && "mappings" in value && Array.isArray(value.mappings) ? value.mappings as Mapping[] : [];
    const orders = buildOrderLines({ ...data, mappings });
    const stocks = [...data.stocks];
    for (const warning of orders.noCountJans) for (const condition of ["new", "used"] as const) {
      if (!stocks.some(x => x.jan_code === warning.jan_code && x.condition === condition)) stocks.push({ jan_code: warning.jan_code, condition, selling: 0, inspecting: 0 });
    }
    const result = calculateSellableStock({ stocks, orders: orders.lines, fba: value, mirror: data.mirror, now: options.now ?? new Date().toISOString(), sku_master: data.skuMaster });
    return { ok: true as const, ...applyOrderWarnings(result, orders), fba_reason: fba.ok ? null : fba.reason, ...(options.includeWatch ? { watch: value && typeof value === "object" && "watch" in value ? value.watch : null } : {}) };
  } catch {
    return { ok: false as const, reason: "DB の読み取りに失敗しました" };
  }
}

