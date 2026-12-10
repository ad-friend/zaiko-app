import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
// @ts-expect-error Node type stripping
import { readAmazonSales, AmazonSalesRangeTooLargeError, amazonSalesDiagnosticResponse, refundPart } from './amazon-sales.ts';
import { amazonSalesResponse } from './amazon-sales-response';

type Row = Record<string, any>;
function client(tables: Record<string, Row[]>, failPage = false) {
  const db = { from(table: string) {
    let rows = tables[table] ?? [];
    const q = { select(_s: string) { return q; }, gte(k: string, v: string) { rows = rows.filter(r => r[k] >= v); return q; }, lt(k: string, v: string) { rows = rows.filter(r => r[k] < v); return q; }, eq(k: string, v: string) { rows = rows.filter(r => r[k] === v); return q; }, in(k: string, values: unknown[]) { rows = rows.filter(r => values.map(String).includes(String(r[k]))); return q; }, order(_k: string) { return q; }, async range(a: number, b: number) { if (failPage && a >= 1000) return { data: null, error: {} }; return { data: rows.slice(a, b + 1), error: null }; }, insert() { throw Error('write'); }, update() { throw Error('write'); }, upsert() { throw Error('write'); }, delete() { throw Error('write'); } }; return q;
  }, rpc() { throw Error('rpc'); } };
  return db as unknown as SupabaseClient;
}
const base = () => ({
  amazon_order_heads: [{ order_id: 'A', ordered_at: '2024-01-01T15:00:00Z' }, { order_id: 'B', ordered_at: '2024-01-01T14:59:59Z' }],
  amazon_order_head_items: [{ order_id: 'A', order_item_id: '1', sku: 'secret', quantity: 2 }, { order_id: 'A', order_item_id: '2', sku: 'other', quantity: 1 }],
  sales_transactions: [{ id: 1, amazon_order_id: 'A', sku: 'secret', stock_id: 10, amount: 100, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Order', posted_date: '2024-01-02T00:00:00Z' }, { id: 2, amazon_order_id: 'A', sku: 'secret', stock_id: 10, amount: -20, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Refund', posted_date: '2024-01-02T00:00:00Z' }, { id: 3, amazon_order_id: 'A', sku: 'secret', stock_id: 11, amount: -5, amount_type: 'Fee', transaction_type: 'Adjustment', posted_date: '2024-01-02T00:00:00Z' }, { id: 4, amazon_order_id: 'external', amount: 500, posted_date: '2024-01-02T00:00:00Z' }],
  inbound_items: [{ id: 10, order_id: 'A', effective_unit_price: 10 }, { id: 11, order_id: 'A', effective_unit_price: 20 }],
});
test('明細のない注文は Order の在庫を重複なく結び、不明な在庫は未結合にする', async () => {
 const rows = [
  { id: 1, amazon_order_id: ' A ', transaction_type: 'Order', stock_id: 10 },
  { id: 2, amazon_order_id: 'A', transaction_type: 'Order', stock_id: 10 },
  { id: 3, amazon_order_id: 'A', transaction_type: 'Order', stock_id: 11 },
  { id: 4, amazon_order_id: 'B', transaction_type: 'Order' },
  { id: 5, amazon_order_id: 'C', transaction_type: 'Order', stock_id: 12 },
 ].map(row => ({ ...row, amount: 1, posted_date: '2024-01-02T00:00:00Z' }));
 const r = await readAmazonSales(client({ sales_transactions: rows, inbound_items: [
  { id: 10, order_id: ' A ', effective_unit_price: 30 }, { id: 11, order_id: 'wrong', effective_unit_price: 50 }, { id: 12, order_id: 'C', effective_unit_price: null },
 ] }), '2024-01-02', '2024-01-03');
 assert.equal(r.days[0].cost, 30); assert.equal(r.days[0].units, null); assert.equal(r.days[0].complete.units, false);
 assert.equal(r.days[0].unlinkedCostItems, 3); assert.equal(r.days[0].complete.cost, false);
 assert.equal(r.coverage.costItems, 4); assert.equal(r.coverage.linkedCostItems, 1);
});
test('JST、重複取引、返金、調整、未結合原価と匿名化', async () => {
 const r = await readAmazonSales(client(base()), '2024-01-02', '2024-01-03');
 assert.equal(r.days.length, 1); const d = r.days[0];
 assert.equal(d.orders, 1); assert.equal(d.units, 3); assert.equal(d.sales, 75); assert.equal(d.refunds, -20); assert.equal(d.adjustments, -5); assert.equal(d.cost, 30); assert.equal(d.unlinkedCostItems, 1); assert.equal(d.complete.cost, false); assert.equal(r.coverage.unlinkedTransactions, 1);
 assert.deepEqual(d.amounts, [{transaction_type:'Order', amount_type:'Charge', amount_description:'Principal', amount:100}, {transaction_type:'Refund', amount_type:'Charge', amount_description:'Principal', amount:-20}, {transaction_type:'Adjustment', amount_type:'Fee', amount_description:null, amount:-5}]); assert.deepEqual(r.months[0].amounts, d.amounts);
 const { refundOrders: _orders, ...summary } = r; // 返金の注文一覧は 02 が注文を探すために注文番号・SKU をわざと持つ（M-03 v173）
 assert.ok(!JSON.stringify(summary).includes('secret')); assert.ok(!JSON.stringify(r).includes('external'));
});
test('空期間と値不明は null、そろっていない', async () => {
 const empty = await readAmazonSales(client({}), '2024-01-02', '2024-01-03'); assert.deepEqual(empty.days, []); assert.equal(empty.coverage.oldest, null);
 const data = base(); data.sales_transactions[0].amount = null as any; data.sales_transactions = data.sales_transactions.slice(0, 1); data.amazon_order_head_items[0].quantity = null as any;
 const r = await readAmazonSales(client(data), '2024-01-02', '2024-01-03'); assert.equal(r.days[0].sales, null); assert.equal(r.days[0].complete.sales, false); assert.equal(r.days[0].complete.units, false);
});
test('同一 SKU の複数明細が結べないときは Order の在庫を使う', async () => {
 const data = base(); data.amazon_order_head_items[1].sku = 'secret'; const r = await readAmazonSales(client(data), '2024-01-02', '2024-01-03'); assert.equal(r.days[0].cost, 10); assert.equal(r.days[0].unlinkedCostItems, 0);
});
test('ページ途中の失敗と上限超え', async () => {
 const many = Array.from({length: 200001}, (_, i) => ({ id: i, posted_date: '2024-01-02T00:00:00Z' }));
 await assert.rejects(readAmazonSales(client({sales_transactions: many}, true), '2024-01-02', '2024-01-03'), /読み取りに失敗/);
 await assert.rejects(readAmazonSales(client({sales_transactions: many}), '2024-01-02', '2024-01-03'), AmazonSalesRangeTooLargeError);
});
test('100 件を超える注文を並べて読んでも、全部の明細・取引・原価を数える', async () => {
 const n = 950, heads = [], items = [], txs = [], stocks = [];
 for (let i = 0; i < n; i++) { const id = 'O' + i; heads.push({ order_id: id, ordered_at: '2024-01-02T01:00:00Z' }); items.push({ order_id: id, order_item_id: '1', sku: 'S' + i, quantity: 1 }); txs.push({ id: i + 1, amazon_order_id: id, sku: 'S' + i, stock_id: 1000 + i, amount: 100, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Order', posted_date: '2024-01-02T02:00:00Z' }); stocks.push({ id: 1000 + i, order_id: id, effective_unit_price: 40 }); }
 const r = await readAmazonSales(client({ amazon_order_heads: heads, amazon_order_head_items: items, sales_transactions: txs, inbound_items: stocks }), '2024-01-02', '2024-01-03');
 const d = r.days[0]; assert.equal(d.orders, n); assert.equal(d.units, n); assert.equal(d.sales, 100 * n); assert.equal(d.cost, 40 * n); assert.equal(d.unlinkedCostItems, 0); assert.equal(r.coverage.linkedOrders, n);
});
for (const stage of ['heads', 'items', 'posted', 'prior', 'stocks'] as const) {
 test(`500 は ${stage} と安全な分類を返す`, async () => {
  process.env.READONLY_API_KEY = 'test-readonly';
  const tables = base();
  const db = client(tables);
  const original = db.from.bind(db);
  db.from = ((table: string) => {
   const q: any = original(table); const originalRange = q.range;
   let isPrior = false; const originalEq = q.eq;
   q.eq = (...args: any[]) => { isPrior = true; return originalEq(...args); };
   q.range = async (...args: any[]) => {
    const current = table === 'amazon_order_heads' ? 'heads' : table === 'amazon_order_head_items' ? 'items' : table === 'inbound_items' ? 'stocks' : isPrior ? 'prior' : 'posted';
    if (current === stage) return { data: null, error: { code: '57014', message: 'timeout order SECRET-ORDER SKU-SECRET 12345' } };
    return originalRange(...args);
   };
   return q;
  }) as typeof db.from;
  const request = new Request('http://localhost/api/readonly/amazon-sales?from=2024-01-02&to=2024-01-03', { headers: { authorization: 'Bearer test-readonly' } });
  const response = await amazonSalesDiagnosticResponse(request, amazonSalesResponse, async () => db, readAmazonSales);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, stage, code: '57014', hint_kind: 'timeout' });
 });
}
test('任意の code と message は公開しない', async () => {
 const { AmazonSalesReadError } = await import('./amazon-sales');
 const error = new AmazonSalesReadError('heads', { code: 'SECRET-SKU', message: 'SECRET-ORDER 12345' });
 assert.equal(error.code, 'unknown'); assert.equal(error.hint_kind, 'other');
});
test('注文日と Order の推定日、未結合と最新取引日', async () => {
 const r = await readAmazonSales(client({
  amazon_order_heads: [{ order_id: 'A', ordered_at: '2023-12-30T16:00:00Z' }],
  sales_transactions: [
   { id: 1, amazon_order_id: ' A ', transaction_type: 'Order', amount: 10, posted_date: '2024-01-02T01:00:00Z' },
   { id: 2, amazon_order_id: 'B', transaction_type: 'Order', amount: 20, posted_date: '2024-01-02T03:00:00Z' },
   { id: 3, amazon_order_id: 'B', transaction_type: 'Order', amount: 30, posted_date: '2024-01-02T02:00:00Z' },
   { id: 4, amazon_order_id: 'C', transaction_type: 'Refund', amount: -5, posted_date: '2024-01-02T16:00:00Z' },
   { id: 5, amazon_order_id: ' ', amount: 1, posted_date: '2024-01-02T10:00:00Z' },
   { id: 6, amazon_order_id: 'D', transaction_type: 'Refund', amount: -1, posted_date: '2024-01-02T10:00:00Z' },
   { id: 7, amazon_order_id: 'C', transaction_type: 'Order', posted_date: '2023-11-18T16:00:00Z' },
  ],
 }), '2024-01-02', '2024-01-04');
 assert.equal(r.days.find(d => d.date === '2023-12-31')?.sales, 10);
 assert.equal(r.days.find(d => d.date === '2024-01-02')?.sales, 50);
 assert.equal(r.days.find(d => d.date === '2023-11-19')?.refunds, -5);
 assert.equal(r.coverage.estimatedOrders, 2); assert.equal(r.coverage.unlinkedTransactions, 2);
 assert.equal(r.coverage.transactionsWithoutOrderId, 1); assert.equal(r.coverage.transactionsNewestPosted, '2024-01-03');
 // 期間より前の注文日の分は金額だけ。注文の数は期間内の注文日（B）だけ＝月ごとに読んでも二重に数えない
 assert.equal(r.days.find(d => d.date === '2023-12-31')?.orders, 0); assert.equal(r.days.find(d => d.date === '2023-11-19')?.orders, 0);
 assert.equal(r.days.find(d => d.date === '2024-01-02')?.orders, 1); assert.equal(r.coverage.orders, 1);
});

test('期間より前の注文日の返金は、数量・原価を数えず欠けの印も付けない', async () => {
 const r = await readAmazonSales(client({
  amazon_order_heads: [], amazon_order_head_items: [{ order_id: 'P', order_item_id: '1', sku: 's', quantity: 1 }],
  sales_transactions: [
   { id: 1, amazon_order_id: 'P', transaction_type: 'Order', stock_id: 5, amount: 100, posted_date: '2023-12-20T00:00:00Z' },
   { id: 2, amazon_order_id: 'P', transaction_type: 'Refund', stock_id: 5, amount: -100, posted_date: '2024-01-02T00:00:00Z' },
  ],
  inbound_items: [{ id: 5, order_id: 'P', effective_unit_price: 40 }],
 }), '2024-01-01', '2024-02-01');
 const d = r.days.find(x => x.date === '2023-12-20')!;
 assert.equal(d.refunds, -100); assert.equal(d.orders, 0); assert.equal(d.units, null); assert.equal(d.cost, null);
 assert.equal(d.unlinkedCostItems, 0); assert.equal(d.complete.cost, true); assert.equal(r.coverage.costItems, 0);
});
test('M-03 v167：返金は返金された日（日本時間）で別に合わせる。注文と結べない返金も入れ、期間の外は入れない', async () => {
 const tables = base();
 tables.sales_transactions.push(
  { id: 90, amazon_order_id: 'Z', sku: 'x', stock_id: null, amount: -300, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Refund', posted_date: '2024-01-02T15:30:00Z' } as any,
  { id: 91, amazon_order_id: 'Z', sku: 'x', stock_id: null, amount: -999, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Refund', posted_date: '2024-01-03T15:30:00Z' } as any,
 );
 const r = await readAmazonSales(client(tables), '2024-01-02', '2024-01-04');
 assert.deepEqual(r.refundsByPostedDay, [{ date: '2024-01-02', amount: -20 }, { date: '2024-01-03', amount: -300 }]);
});

test('M-03 v173：返金を返金の日×注文×SKUで分け、商品代・手数料・それ以外と返品の数量を出す。合計は返金日の合計と同じ', async () => {
 const tx = (id: number, order: string, sku: string, amount: number, type: string, desc: string, posted = '2024-01-02T03:00:00Z') => ({ id, amazon_order_id: order, sku, stock_id: null, amount, amount_type: type, amount_description: desc, transaction_type: 'Refund', posted_date: posted });
 const r = await readAmazonSales(client({
  amazon_order_heads: [], amazon_order_head_items: [], inbound_items: [],
  sales_transactions: [
   tx(1, 'R1', 'S1', -2000, 'Charge', 'Principal'), tx(2, 'R1', 'S1', -200, 'Charge', 'Tax'), tx(3, 'R1', 'S1', -50, 'Charge', 'ShippingCharge'),
   tx(4, 'R1', 'S1', 300, 'Fee', 'Commission'), tx(5, 'R1', 'S1', -60, 'Fee', 'RefundCommission'), tx(6, 'R1', 'S1', 100, 'Fee', 'RestockingFee'),
   tx(7, 'R2', 'S2', -1000, 'Charge', 'Principal'), tx(8, 'R3', 'S3', -700, 'Charge', 'Principal', '2024-01-02T16:00:00Z'),
   tx(9, 'R1', 'S1', -5, 'Charge', 'Principal', '2024-02-01T00:00:00Z'),
  ],
  amazon_orders: [
   { id: 1, amazon_order_id: 'R1', sku: 'S1', quantity: 2, reconciliation_status: 'returned' }, { id: 2, amazon_order_id: 'R1', sku: 'S9', quantity: 1, reconciliation_status: 'reconciled' },
   { id: 3, amazon_order_id: 'R2', sku: 'S2', quantity: 1, reconciliation_status: 'reconciled' },
  ],
 }), '2024-01-02', '2024-01-04');
 assert.deepEqual(r.refundOrders, [
  { date: '2024-01-02', order_id: 'R1', sku: 'S1', item: -2250, fees: 240, other: 100, returned: true, returned_quantity: 2 },
  { date: '2024-01-02', order_id: 'R2', sku: 'S2', item: -1000, fees: 0, other: 0, returned: false, returned_quantity: null },
  { date: '2024-01-03', order_id: 'R3', sku: 'S3', item: -700, fees: 0, other: 0, returned: false, returned_quantity: null },
 ]);
 for (const d of r.refundsByPostedDay) assert.equal(r.refundOrders.filter(o => o.date === d.date).reduce((n, o) => n + o.item + o.fees + o.other, 0), d.amount);
});

test('M-03 v173：返金の内訳の分け方（在庫アプリの保存の形「Transaction report CSV — 〇〇」と調整の種類も）', async () => {

 const cases: Array<[string, string | null, string]> = [
  ['Charge', 'Principal', 'item'], ['Charge', 'Tax', 'item'], ['Charge', 'Transaction report CSV — ShippingCharge', 'item'], ['Charge', 'Transaction report CSV — ShippingTax', 'item'],
  ['ChargeAdjustment', 'Transaction report CSV — Goodwill', 'item'], ['Charge', 'Transaction report CSV — RestockingFee', 'other'], ['Charge', 'RestockingFee', 'other'],
  ['Fee', 'Commission', 'fees'], ['Fee', 'Transaction report CSV — RefundCommission', 'fees'], ['FeeAdjustment', 'Transaction report CSV — ShippingChargeback', 'fees'],
  ['ItemPrice', 'Principal', 'item'], ['ItemFees', 'Commission', 'fees'], ['Points', 'PointsReturned', 'other'], ['Promotion', 'Shipping', 'other'],
 ];
 for (const [amount_type, amount_description, expected] of cases) assert.equal(refundPart({ amount_type, amount_description }), expected, `${amount_type} ${amount_description}`);
});

test('M-03 v173：同じ注文・SKU の返金が2日に分かれても、返品の数量は最初の日だけに付ける', async () => {
 const tx = (id: number, posted: string, amount: number) => ({ id, amazon_order_id: 'R1', sku: 'S1', stock_id: null, amount, amount_type: 'Charge', amount_description: 'Principal', transaction_type: 'Refund', posted_date: posted });
 const r = await readAmazonSales(client({ amazon_order_heads: [], amazon_order_head_items: [], inbound_items: [],
  sales_transactions: [tx(1, '2024-01-02T03:00:00Z', -1000), tx(2, '2024-01-03T03:00:00Z', -50)],
  amazon_orders: [{ id: 1, amazon_order_id: 'R1', sku: 'S1', quantity: 1, reconciliation_status: 'returned' }] }), '2024-01-02', '2024-01-04');
 assert.deepEqual(r.refundOrders.map(o => [o.date, o.returned, o.returned_quantity]), [['2024-01-02', true, 1], ['2024-01-03', false, null]]);
});
