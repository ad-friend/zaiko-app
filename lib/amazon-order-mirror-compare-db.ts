// @ts-ignore Node type stripping
import { getJanGroupMap } from "./jan-groups.ts";
// @ts-ignore Node type stripping
import { buildLocalJanLookupMaps, resolveJanFromLocalMaps } from "./amazon-order-local-jan.ts";
// @ts-ignore Node の型除去試験用。
import { compareOrderMirror } from './amazon-order-mirror-compare.ts';

type DB = any;
const PAGE = 1000;
export const japanDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export async function createCompareClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('照合のサーバー設定が不足しています');
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) } });
}
const chunks = <T,>(a: T[], n: number) => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
function deadline(ms: number) { const end = Date.now() + ms; return () => { if (Date.now() >= end) throw new Error('時間上限'); }; }
async function all(make: () => any, check: () => void) { const result: any[] = []; for (let offset = 0;; offset += PAGE) { check(); const { data, error } = await make().range(offset, offset + PAGE - 1); check(); if (error) throw error; result.push(...(data ?? [])); if ((data ?? []).length < PAGE) return result; } }
async function state(db: DB, key: string) { const { data, error } = await db.from('amazon_order_mirror_state').select('value').eq('key', key).maybeSingle(); if (error) throw error; return data?.value ?? null; }
async function put(db: DB, key: string, value: any) { const { error } = await db.from('amazon_order_mirror_state').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }); if (error) throw error; }
export async function calculateCompare(db: DB, limit = 90000) {
  const check = deadline(limit);
  try {
    const initial = await state(db, 'initial'); const t0 = initial?.startedAt; if (!t0 || !Number.isFinite(Date.parse(t0))) throw new Error('開始日時がありません');
    const heads = await all(() => db.from('amazon_order_heads').select('order_id,order_status,fulfillment_channel,ordered_at,amazon_updated_at,reflection_reason,reflection_status,sales_channel').or(`ordered_at.gte."${t0}",amazon_updated_at.gte."${t0}"`).order('order_id'), check);
    const recent = await all(() => db.from('amazon_orders').select('amazon_order_id').gte('created_at', t0).order('amazon_order_id'), check);
    const ids = [...new Set([...heads.map(x => x.order_id), ...recent.map(x => x.amazon_order_id)])];
    const orders: any[] = [], stock: any[] = [], items: any[] = [];
    for (const group of chunks(ids, 100)) {
      orders.push(...await all(() => db.from('amazon_orders').select('amazon_order_id,sku,condition_id,reconciliation_status,quantity,jan_code,created_at').in('amazon_order_id', group).order('amazon_order_id').order('sku').order('id'), check));
      stock.push(...await all(() => db.from('inbound_items').select('order_id,jan_code,condition_type,parent_item_id').in('order_id', group).order('order_id').order('id'), check));
      items.push(...await all(() => db.from('amazon_order_head_items').select('order_id,order_item_id,sku,quantity,asin,condition_type,condition_source').in('order_id', group).order('order_id').order('order_item_id'), check));
    }
    const skus = [...new Set(orders.map(x => x.sku).filter(Boolean))]; const mappings: any[] = [];
    for (const group of chunks(skus, 100)) mappings.push(...await all(() => db.from('sku_mappings').select('sku,jan_code,quantity').eq('platform', 'Amazon').in('sku', group).order('id'), check));
    check(); const janMaps = await buildLocalJanLookupMaps(db, items.map(x => x.asin ?? ""), items.map(x => x.sku ?? "")); check();
    const janGroupMap = await getJanGroupMap(db); check();
    const freshness = await state(db, 'w'); check();
    return compareOrderMirror({ heads, items, orders, stock, mappings, t0, now: new Date().toISOString(), freshness, janGroupMap, janOf: (sku, asin) => resolveJanFromLocalMaps(sku, asin, janMaps.asinToJan, janMaps.skuToJan) });
  } catch (e: any) { return { complete: false as const, reason: String(e?.message ?? '読み取りに失敗しました') }; }
}
export async function readDaily(db: DB, date: string) {
  const result = await state(db, `compare:daily:${date}`); if (!result) return null;
  if (!result.complete) return result;
  const differences = [...(result.differences ?? [])];
  for (let i = 2; i <= (result.parts ?? 1); i++) { const part = await state(db, `compare:daily:${date}:${i}`); if (!Array.isArray(part)) throw new Error('保存結果が不足しています'); differences.push(...part); }
  return { ...result, differences };
}
export async function saveDaily(db: DB, date: string, result: any) {
  const key = `compare:daily:${date}`;
  if (!result.complete) return put(db, key, result);
  const parts = chunks(result.differences, 500);
  for (let i = 1; i < parts.length; i++) await put(db, `${key}:${i + 1}`, parts[i]);
  await put(db, key, { ...result, differences: parts[0] ?? [], parts: Math.max(1, parts.length) });
}
export async function runDailyCompare(db: DB, date = japanDate()) {
  if ((await state(db, `compare:daily:${date}`))?.complete) return null;
  const result = await calculateCompare(db);
  if (result.complete) { const pending = await state(db, 'compare:pending'); result.counts['保留の解除'] = pending?.releases?.[date] ?? 0; }
  await saveDaily(db, date, result);
  return result;
}
export async function markCompare(db: DB, savedIds: string[], limit = 15000) {
  const check = deadline(limit); const record = await state(db, 'compare:pending') ?? {}; const pending = record.orders ?? {}; const releases = record.releases ?? {}; 
  const ids = [...new Set([...savedIds, ...Object.keys(pending)])] as string[]; let released = 0;
  for (const group of chunks(ids, 100)) {
    const heads = await all(() => db.from('amazon_order_heads').select('order_id,order_status').in('order_id', group).order('order_id'), check);
    const rows = await all(() => db.from('amazon_orders').select('amazon_order_id').in('amazon_order_id', group).order('amazon_order_id'), check);
    const seen = [...new Set(rows.map(x => x.amazon_order_id))];
    if (seen.length) { check(); const { error } = await db.from('amazon_order_heads').update({ seen_at: new Date().toISOString() }).in('order_id', seen).is('seen_at', null); if (error) throw error; }
    for (const h of heads) { if (['PENDING', 'PENDING_AVAILABILITY'].includes(h.order_status)) pending[h.order_id] ??= new Date().toISOString(); else if (pending[h.order_id]) { delete pending[h.order_id]; released++; } }
  }
  check(); const date = japanDate(); releases[date] = (releases[date] ?? 0) + released; await put(db, 'compare:pending', { orders: pending, releases }); return released;
}


export async function runDailyCompareWhenReady(
  db: DB, dailyCompletedDate: string | null | undefined, date = japanDate(),
  run: typeof runDailyCompare = runDailyCompare,
) {
  return dailyCompletedDate === date ? run(db, date) : null;
}

