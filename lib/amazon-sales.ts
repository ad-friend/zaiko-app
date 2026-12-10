import type { SupabaseClient } from '@supabase/supabase-js';
import { parseAmazonSalesRange } from './amazon-sales-range';

export class AmazonSalesRangeTooLargeError extends Error {
  constructor() { super('読み取り行数の上限を超えました。範囲を狭めてください。'); this.name = 'AmazonSalesRangeTooLargeError'; }
}
export type AmazonSalesStage = 'heads' | 'items' | 'transactions' | 'posted' | 'prior' | 'stocks' | 'returns' | 'unknown';
export class AmazonSalesReadError extends Error {
  readonly code: string;
  readonly hint_kind: string;
  constructor(readonly stage: AmazonSalesStage, cause: unknown) {
    super('Amazon 売上の読み取りに失敗しました');
    const e = cause && typeof cause === 'object' ? cause as Record<string, unknown> : {};
    const code = typeof e.code === 'string' ? e.code : '';
    this.code = /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code) ? code : 'unknown';
    const message = typeof e.message === 'string' ? e.message.toLowerCase() : '';
    this.hint_kind = /timeout|timed out/.test(message) ? 'timeout' : /uri too long|url too long/.test(message) ? 'url_too_long' : /permission denied/.test(message) ? 'permission_denied' : /fetch failed|network/.test(message) ? 'network_error' : 'other';
  }
}
export async function amazonSalesDiagnosticResponse(
  request: Request,
  respond: (request: Request, create: () => Promise<SupabaseClient>, read: typeof readAmazonSales) => Promise<Response>,
  create: () => Promise<SupabaseClient>, read: typeof readAmazonSales,
): Promise<Response> {
  let failure: unknown;
  const response = await respond(request, async () => {
    try { return await create(); } catch (error) { failure = error; throw error; }
  }, async (...args) => {
    try { return await read(...args); } catch (error) { failure = error; throw error; }
  });
  if (response.status !== 500) return response;
  const error = failure instanceof AmazonSalesReadError ? failure : new AmazonSalesReadError('unknown', null);
  return Response.json({ ok: false, stage: error.stage, code: error.code, hint_kind: error.hint_kind }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
}
const PAGE = 1000, LIMIT = 200000, BATCH = 100, PARALLEL = 8;
type Row = Record<string, unknown>;
const number = (v: unknown): number | null => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const day = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v) + 9 * 3600000).toISOString().slice(0, 10) : null;
const key = (v: unknown) => v == null ? '' : String(v);
const ITEM_REFUND = new Set(['principal', 'tax', 'shippingcharge', 'shippingtax', 'giftwrap', 'giftwraptax', 'giftwrapcharge']);
/** 返金の取引を、商品代（item）・手数料（fees）・それ以外（other）に分ける。 */
export function refundPart(t: Row): 'item' | 'fees' | 'other' {
  // 在庫アプリは API の標準の内訳以外を「Transaction report CSV — 〇〇」の形で保存する＝最後の「—」の後ろで見る
  const description = key(t.amount_description).split('—').pop()!.replace(/\s/g, '').toLowerCase(), type = key(t.amount_type).replace(/\s/g, '').toLowerCase();
  if (description === 'restockingfee') return 'other';
  if (type.startsWith('charge') || type === 'itemprice') return ITEM_REFUND.has(description) || !description.includes('fee') ? 'item' : 'other';
  if (type.startsWith('fee') || type === 'itemfees') return 'fees';
  return 'other';
}

/** SELECT のみ。未結合取引は期間内の posted_date を基準に数える。 */
export async function readAmazonSales(db: SupabaseClient, from: string, to: string) {
  const range = parseAmazonSalesRange(from, to);
  if (!range) throw new Error('期間が不正です');
  let readCount = 0;
  async function pages(stage: AmazonSalesStage, build: () => any): Promise<Row[]> { // Supabase query builders vary by filter
    const rows: Row[] = [];
    for (let offset = 0; ; offset += PAGE) {
      let result: { data: Row[] | null; error: unknown };
      try { result = await build().range(offset, offset + PAGE - 1); }
      catch (error) { throw new AmazonSalesReadError(stage, error); }
      const { data, error } = result;
      if (error || !data) throw new AmazonSalesReadError(stage, error);
      readCount += data.length;
      if (readCount > LIMIT) throw new AmazonSalesRangeTooLargeError();
      rows.push(...data);
      if (data.length < PAGE) return rows;
    }
  }
  // posted_date で絞る読みは posted_date の索引の順に並べる（id 順だと表全体を見て時間切れになった 12/10）
  const priorStart = new Date(Date.parse(range.startIso) - 45 * 86400000).toISOString();
  const [txs, prior] = await Promise.all([
    pages('posted', () => db.from('sales_transactions').select('id,amazon_order_id,sku,amount,amount_type,amount_description,transaction_type,stock_id,posted_date').gte('posted_date', range.startIso).lt('posted_date', range.endIso).order('posted_date').order('id')),
    pages('prior', () => db.from('sales_transactions').select('id,amazon_order_id,posted_date').gte('posted_date', priorStart).lt('posted_date', range.startIso).eq('transaction_type', 'Order').order('posted_date').order('id')),
  ]);
  const orderId = (v: unknown) => key(v).trim();
  const ids = [...new Set(txs.map(t => orderId(t.amazon_order_id)).filter(Boolean))];
  const batches = (list: string[]) => { const out: string[][] = []; for (let i = 0; i < list.length; i += BATCH) out.push(list.slice(i, i + BATCH)); return out; };
  // 100 件ずつの読み取りを PARALLEL 本ずつ並べて読む（順番に読むと 1 か月 1,000 件で時間切れになる）
  async function eachBatch(list: string[], read: (batch: string[]) => Promise<Row[]>): Promise<Row[]> {
    const groups = batches(list), out: Row[][] = new Array(groups.length); let next = 0;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, groups.length) }, async () => { while (next < groups.length) { const i = next++; out[i] = await read(groups[i]); } }));
    return out.flat();
  }
  const [heads, items] = await Promise.all([
    eachBatch(ids, batch => pages('heads', () => db.from('amazon_order_heads').select('order_id,ordered_at,order_status').in('order_id', batch).order('order_id'))),
    eachBatch(ids, batch => pages('items', () => db.from('amazon_order_head_items').select('order_id,order_item_id,sku,quantity').in('order_id', batch).order('order_id').order('order_item_id'))),
  ]);
  const stockIds = [...new Set(txs.map(t => key(t.stock_id)).filter(Boolean))];
  const stocks = await eachBatch(stockIds, batch => pages('stocks', () => db.from('inbound_items').select('id,order_id,effective_unit_price').in('id', batch).order('id')));
  const byOrder = new Map(heads.map(h => [orderId(h.order_id), h]));
  const earliest = new Map<string, number>();
  for (const t of [...prior, ...txs.filter(t => t.transaction_type === 'Order')]) {
    const id = orderId(t.amazon_order_id), time = Date.parse(key(t.posted_date));
    if (id && Number.isFinite(time) && time < (earliest.get(id) ?? Infinity)) earliest.set(id, time);
  }
  const dates = new Map<string, string>(); let estimatedOrders = 0;
  for (const id of ids) {
    const actual = day(byOrder.get(id)?.ordered_at), time = earliest.get(id);
    const estimated = time === undefined ? null : day(new Date(time).toISOString());
    if (actual) dates.set(id, actual);
    else if (estimated) { dates.set(id, estimated); estimatedOrders++; }
  }
  const stock = new Map(stocks.map(s => [key(s.id), s]));
  const itemKey = (o: unknown, s: unknown) => JSON.stringify([orderId(o), key(s)]);
  const itemCounts = new Map<string, number>();
  for (const item of items) { const k = itemKey(item.order_id, item.sku); itemCounts.set(k, (itemCounts.get(k) ?? 0) + 1); }
  const costStocks = new Map<string, Set<string>>();
  for (const t of txs) {
    const s = stock.get(key(t.stock_id)); const k = itemKey(t.amazon_order_id, t.sku);
    if (key(t.sku) && s && orderId(s.order_id) === orderId(t.amazon_order_id) && number(s.effective_unit_price) !== null) {
      if (!costStocks.has(k)) costStocks.set(k, new Set());
      costStocks.get(k)!.add(key(s.id));
    }
  }
  type Bucket = { date: string; orders: number; cancellations: number; units: number | null; sales: number | null; amounts: Array<{ transaction_type: string | null; amount_type: string | null; amount_description: string | null; amount: number }>; refunds: number | null; adjustments: number | null; cost: number | null; unlinkedCostItems: number; complete: { units: boolean; sales: boolean; cost: boolean } };
  const buckets = new Map<string, Bucket>();
  function bucket(d: string) { let b = buckets.get(d); if (!b) { b = { date: d, orders: 0, cancellations: 0, units: null, sales: null, amounts: [], refunds: null, adjustments: null, cost: null, unlinkedCostItems: 0, complete: { units: true, sales: true, cost: true } }; buckets.set(d, b); } return b; }
  // 注文の数は、注文日がこの期間に入る注文だけ数える（前の月の注文の返金などは金額だけ前の月の日に足す＝月ごとに読んでも二重に数えない）
  for (const id of ids) { const d = dates.get(id), h = byOrder.get(id); if (d && d >= from && d < to) { bucket(d).orders++; if (key(h?.order_status).toLowerCase() === 'canceled' || key(h?.order_status).toLowerCase() === 'cancelled') bucket(d).cancellations++; } }
  const ordersWithTx = new Set<string>();
  for (const t of txs) {
    const d = dates.get(orderId(t.amazon_order_id)); if (!d) continue;
    const b = bucket(d), n = number(t.amount); ordersWithTx.add(orderId(t.amazon_order_id));
    if (n === null) { b.complete.sales = false; continue; }
    b.sales = (b.sales ?? 0) + n;
    const txType = key(t.transaction_type) || null, amountType = key(t.amount_type) || null, description = key(t.amount_description) || null;
    const entry = b.amounts.find(a => a.transaction_type === txType && a.amount_type === amountType && a.amount_description === description);
    if (entry) entry.amount += n; else b.amounts.push({ transaction_type: txType, amount_type: amountType, amount_description: description, amount: n });
    if (t.transaction_type === 'Refund') b.refunds = (b.refunds ?? 0) + n;
    if (t.transaction_type === 'Adjustment') b.adjustments = (b.adjustments ?? 0) + n;
  }
  for (const id of ids) { const d = dates.get(id); if (d && !ordersWithTx.has(id)) bucket(d).complete.sales = false; }
  const ordersWithItems = new Set<string>();
  const itemGroups = new Map<string, Row[]>();
  for (const item of items) {
    const d = dates.get(orderId(item.order_id)); if (!d || d < from || d >= to) continue; // 数量・原価も期間内の注文日だけ（月ごとに読んでも二重に数えない）
    const b = bucket(d), q = number(item.quantity), k = itemKey(item.order_id, item.sku); ordersWithItems.add(orderId(item.order_id));
    if (q === null || q < 0 || !Number.isInteger(q)) b.complete.units = false; else b.units = (b.units ?? 0) + q;
    const id = orderId(item.order_id); if (!itemGroups.has(id)) itemGroups.set(id, []); itemGroups.get(id)!.push(item);
  }
  const orderTransactions = new Map<string, Row[]>();
  for (const t of txs) if (t.transaction_type === 'Order') { const id = orderId(t.amazon_order_id); if (!orderTransactions.has(id)) orderTransactions.set(id, []); orderTransactions.get(id)!.push(t); }
  let costItems = 0, linkedCostItems = 0;
  for (const id of ids) {
    const d = dates.get(id); if (!d || d < from || d >= to) continue;
    const b = bucket(d), group = itemGroups.get(id) ?? [];
    if (!ordersWithItems.has(id)) b.complete.units = false;
    const linked = (item: Row) => {
      const q = number(item.quantity), k = itemKey(item.order_id, item.sku), found = costStocks.get(k) ?? new Set<string>();
      return !!key(item.sku) && itemCounts.get(k) === 1 && q !== null && Number.isInteger(q) && q > 0 && found.size === q;
    };
    if (group.some(linked)) {
      costItems += group.length;
      for (const item of group) {
        if (!linked(item)) { b.unlinkedCostItems++; b.complete.cost = false; continue; }
        linkedCostItems++;
        for (const stockId of costStocks.get(itemKey(item.order_id, item.sku))!) b.cost = (b.cost ?? 0) + number(stock.get(stockId)!.effective_unit_price)!;
      }
      continue;
    }
    const orderRows = orderTransactions.get(id) ?? [];
    if (!orderRows.length) {
      costItems += group.length; b.unlinkedCostItems += group.length; b.complete.cost = false; continue;
    }
    const stockIds = new Set(orderRows.map(t => key(t.stock_id)).filter(Boolean));
    if (!stockIds.size) { costItems++; b.unlinkedCostItems++; b.complete.cost = false; continue; }
    for (const stockId of stockIds) {
      costItems++; const s = stock.get(stockId), price = number(s?.effective_unit_price);
      if (!s || orderId(s.order_id) !== id || price === null) { b.unlinkedCostItems++; b.complete.cost = false; continue; }
      linkedCostItems++; b.cost = (b.cost ?? 0) + price;
    }
  }
  const days = [...buckets.values()].sort((a,b) => a.date.localeCompare(b.date));
  const months: Bucket[] = [];
  for (const d of days) {
    const date = d.date.slice(0, 7); let m = months.find(x => x.date === date);
    if (!m) { m = { date, orders: 0, cancellations: 0, units: null, sales: null, amounts: [], refunds: null, adjustments: null, cost: null, unlinkedCostItems: 0, complete: { units: true, sales: true, cost: true } }; months.push(m); }
    m.orders += d.orders; m.cancellations += d.cancellations; m.unlinkedCostItems += d.unlinkedCostItems;
    for (const k of ['units','sales','refunds','adjustments','cost'] as const) if (d[k] !== null) m[k] = (m[k] ?? 0) + d[k]!;
    for (const a of d.amounts) { const entry = m.amounts.find(x => x.transaction_type === a.transaction_type && x.amount_type === a.amount_type && x.amount_description === a.amount_description); if (entry) entry.amount += a.amount; else m.amounts.push({ ...a }); }
    for (const k of ['units','sales','cost'] as const) m.complete[k] &&= d.complete[k];
  }
  const missingMonths: string[] = [];
  for (let cursor = from.slice(0, 7); cursor < to; ) {
    if (!months.some(m => m.date === cursor)) missingMonths.push(cursor);
    const [year, month] = cursor.split('-').map(Number);
    cursor = `${year + (month === 12 ? 1 : 0)}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}`;
    if (`${cursor}-01` >= to) break;
  }
  const unlinkedTransactions = txs.filter(t => !dates.has(orderId(t.amazon_order_id))).length;
  const newestPosted = txs.reduce((latest, t) => { const time = Date.parse(key(t.posted_date)); return Number.isFinite(time) ? Math.max(latest, time) : latest; }, -Infinity);
  const transactionCoverage: { estimatedOrders?: number; transactionsNewestPosted?: string | null; transactionsWithoutOrderId?: number } = { estimatedOrders, transactionsNewestPosted: Number.isFinite(newestPosted) ? day(new Date(newestPosted).toISOString()) : null, transactionsWithoutOrderId: txs.filter(t => !orderId(t.amazon_order_id)).length };
  // M-03 v167：返金を「返金された日」（posted_date の日本時間の日）で合わせた物。注文日の数え方の画面で、返金を起きた日に出すため。注文と結べない返金も入れる。
  const refundDays = new Map<string, number>();
  for (const t of txs) {
    if (t.transaction_type !== 'Refund') continue;
    const d = day(key(t.posted_date)), n = number(t.amount);
    if (!d || d < from || d >= to || n === null) continue;
    refundDays.set(d, (refundDays.get(d) ?? 0) + n);
  }
  const refundsByPostedDay = [...refundDays].sort(([a], [b]) => a < b ? -1 : 1).map(([date, amount]) => ({ date, amount }));
  // M-03 v173/v174：返金を「返金された日×注文×SKU」でまとめた一覧（02 が返金の月に売上・手数料・原価を戻すため）。読むだけ。
  // item＝商品代・税・送料の返金、fees＝手数料の戻りなど、other＝それ以外（返品の手数料など）。同じ日の item＋fees＋other は refundsByPostedDay と同じ。
  const refundGroups = new Map<string, { date: string; order_id: string; sku: string; item: number; fees: number; other: number }>();
  for (const t of txs) {
    if (t.transaction_type !== 'Refund') continue;
    const d = day(key(t.posted_date)), n = number(t.amount);
    if (!d || d < from || d >= to || n === null) continue;
    const k = JSON.stringify([d, orderId(t.amazon_order_id), key(t.sku)]);
    let g = refundGroups.get(k);
    if (!g) { g = { date: d, order_id: orderId(t.amazon_order_id), sku: key(t.sku), item: 0, fees: 0, other: 0 }; refundGroups.set(k, g); }
    g[refundPart(t)] += n;
  }
  const refundIds = [...new Set([...refundGroups.values()].map(g => g.order_id).filter(Boolean))];
  const returnRows = await eachBatch(refundIds, batch => pages('returns', () => db.from('amazon_orders').select('id,amazon_order_id,sku,quantity,reconciliation_status').in('amazon_order_id', batch).order('amazon_order_id').order('id')));
  // 同じ注文・SKU の返金が何日かに分かれたときは、返品の印と数量を最初の日だけに付ける（原価を二重に戻さない）
  const firstDay = new Set<string>();
  const refundOrders = [...refundGroups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.order_id.localeCompare(b.order_id) || a.sku.localeCompare(b.sku)).map(g => {
    const once = JSON.stringify([g.order_id, g.sku]);
    if (firstDay.has(once)) return { ...g, returned: false, returned_quantity: null };
    firstDay.add(once);
    const returned = returnRows.filter(r => orderId(r.amazon_order_id) === g.order_id && key(r.reconciliation_status).toLowerCase() === 'returned');
    const sameSku = returned.filter(r => key(r.sku) === g.sku);
    const rows = g.sku && sameSku.length ? sameSku : (g.sku ? [] : returned);
    const quantity = rows.reduce((n, r) => n + (number(r.quantity) ?? 0), 0);
    return { ...g, returned: returned.length > 0, returned_quantity: rows.length ? quantity : null };
  });
  return { version: 1, days, months, refundsByPostedDay, refundOrders, coverage: { oldest: days[0]?.date ?? null, newest: days[days.length - 1]?.date ?? null, missingMonths, unlinkedTransactions, unlinkedTransactionsBasis: 'posted_date の期間内で注文日を決められない取引', ...transactionCoverage, linkedOrders: ordersWithTx.size, orders: ids.filter(id => { const d = dates.get(id); return !!d && d >= from && d < to; }).length, linkedCostItems, costItems, months: months.map(m => ({ month: m.date, complete: m.complete })) } };
}
