import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { compareOrderMirror } from '../../lib/amazon-order-mirror-compare.ts';
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { calculateCompare, runDailyCompare } from '../../lib/amazon-order-mirror-compare-db.ts';
const t0 = '2026-12-03T00:00:00Z', now = '2026-12-04T12:00:00Z';
const head = { order_id: 'o', order_status: 'SHIPPED', fulfillment_channel: 'AMAZON', ordered_at: now, amazon_updated_at: now };
const item = { order_id: 'o', sku: 's', quantity: 1, condition_type: '新品', condition_source: '注文' };
const order = { amazon_order_id: 'o', sku: 's', quantity: 1, condition_id: 'New', reconciliation_status: 'reconciled', jan_code: 'A', created_at: now };
const stock = { order_id: 'o', jan_code: 'A', condition_type: '新品', parent_item_id: null };
const run = (x = {}) => compareOrderMirror({ heads: [head], items: [item], orders: [order], stock: [stock], mappings: [], t0, now, ...x });
test('一致と同じ SKU の複数行', () => { assert.equal(run().counts['一致'], 1); assert.equal(run({items:[item,item], orders:[order,order], stock:[stock,stock]}).counts['一致'], 1); });
test('待ちと期限後、今の窓口だけ、T0 前', () => { assert.equal(run({ orders: [] }).counts['待ち'],1); assert.equal(run({ orders: [], heads:[{...head,amazon_updated_at:'2026-12-04T08:44:59Z'}] }).counts['新しい窓口だけ'],1); assert.equal(run({ heads: [] }).counts['今の窓口だけ'],1); assert.equal(run({ heads: [], orders:[{...order,created_at:'2026-12-02T00:00:00Z'}] }).differences.length,0); });
test('数量、新品中古、不明、返品', () => { assert.equal(run({items:[{...item,quantity:2}]}).counts['数量の違い'],1); assert.equal(run({items:[{...item,quantity:0}]}).counts['一部キャンセル'],1); assert.equal(run({items:[{...item,condition_type:'中古',condition_source:'FBA在庫'}]}).counts['新品中古の違い'],1); assert.equal(run({items:[{...item,condition_type:'不明'}]}).counts['不明'],1); assert.equal(run({items:[{...item,quantity:2}],orders:[order,{...order,quantity:1,reconciliation_status:'returned'}]}).counts['一致'],1); });
test('在庫は JAN と親を数える', () => { const maps=[{sku:'s',jan_code:'A',quantity:1},{sku:'s',jan_code:'B',quantity:1}]; assert.equal(run({mappings:maps,stock:[stock,stock]}).counts['在庫不足'],1); assert.equal(run({stock:[{...stock,parent_item_id:1}]}).counts['在庫不足'],1); assert.equal(run({orders:[{...order,jan_code:null}],mappings:[]}).counts['在庫判定できず'],1); });
test('キャンセル、保留、対象外', () => { const old={...head,amazon_updated_at:'2026-12-04T08:00:00Z'}; assert.equal(run({heads:[{...old,order_status:'CANCELLED'}]}).counts['キャンセルの違い'],1); assert.equal(run({heads:[old],orders:[{...order,reconciliation_status:'canceled'}]}).counts['キャンセルの違い'],1); assert.equal(run({heads:[{...head,order_status:'PENDING'}]}).counts['保留なのに今の窓口にある'],1); assert.equal(run({heads:[{...head,order_status:'UNFULFILLABLE'}]}).counts['対象外'],1); });
test('DB の途中失敗は件数を出さない', async () => { const db={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{value:{startedAt:t0}}})}),or:()=>({order:()=>({range:async()=>({error:new Error('失敗')})})})})})}; const r=await calculateCompare(db); assert.equal(r.complete,false); assert.equal('counts' in r,false); });
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { markCompare, runDailyCompareWhenReady } from '../../lib/amazon-order-mirror-compare-db.ts';

test('中古の細かい状態と completed の在庫', () => {
  const used = { ...order, condition_id: 'Used', reconciliation_status: 'completed' };
  assert.equal(run({ items: [{ ...item, condition_type: '中古' }], orders: [used], stock: [{ ...stock, condition_type: '中古-良い' }] }).counts['在庫不足'], 0);
  assert.equal(run({ orders: [{ ...order, reconciliation_status: 'completed' }], stock: [] }).counts['在庫不足'], 1);
});
test('返品済み SKU は数量と状態を比較しない', () => {
  const result = run({ items: [{ ...item, quantity: 1, condition_type: '中古' }], orders: [{ ...order, reconciliation_status: 'returned' }] });
  assert.equal(result.counts['返品済み'], 1);
  assert.equal(result.counts['数量の違い'], 0);
  assert.equal(result.counts['新品中古の違い'], 0);
  assert.equal(result.counts['キャンセルの違い'], 0);
});
test('出どころ別の状態、待ちの境界、対象外', () => {
  for (const source of ['注文', '出品の表', 'FBA在庫']) assert.equal(run({ items: [{ ...item, condition_type: '中古', condition_source: source }] }).counts['新品中古の違い'], 1);
  assert.equal(run({ orders: [], heads: [{ ...head, amazon_updated_at: '2026-12-04T08:45:00Z' }] }).counts['待ち'], 1);
  assert.equal(run({ heads: [{ ...head, fulfillment_channel: 'NON_AMAZON' }] }).counts['対象外'], 1);
  assert.equal(run({ heads: [{ ...head, order_status: 'CANCELLED' }] }).counts['キャンセルの違い'], 0);
  assert.equal(run({ orders: [{ ...order, reconciliation_status: 'canceled' }] }).counts['キャンセルの違い'], 0);
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
function fakeDb(initial: Record<string, Any> = {}) {
  const values: Record<string, Any> = structuredClone(initial);
  const tables: Record<string, Any[]> = { amazon_order_heads: [], amazon_orders: [], inbound_items: [], amazon_order_head_items: [], sku_mappings: [] };
  return { values, tables, from(table: string) {
    let key: Any; let filter: Any;
    const q: Any = {
      select() { return q; }, eq(field: string, value: Any) { if (field === 'key') key = value; return q; },
      in(field: string, value: Any) { filter = [field, value]; return q; }, is() { return q; }, order() { return q; }, gte() { return q; }, or() { return q; },
      async maybeSingle() { return { data: values[key] === undefined ? null : { value: values[key] }, error: null }; },
      async upsert(row: Any) { values[row.key] = structuredClone(row.value); return { error: null }; },
      async range() { return { data: (tables[table] ?? []).filter((row: Any) => !filter || filter[1].includes(row[filter[0]])), error: null }; },
      update() { return q; }, then(resolve: Any) { resolve({ error: null }); },
    }; return q;
  } };
}
test('保留解除を繰り返しても一度だけ数える', async () => {
  const db = fakeDb(); db.tables.amazon_order_heads.push({ order_id: 'o', order_status: 'PENDING' });
  await markCompare(db, ['o']); db.tables.amazon_order_heads[0].order_status = 'SHIPPED';
  assert.equal(await markCompare(db, ['o']), 1); assert.equal(await markCompare(db, ['o']), 0);
});
test('完了済みの日は再実行せず、未完了なら再実行する', async () => {
  const date = '2026-12-04'; const db = fakeDb({ initial: { startedAt: t0 }, [`compare:daily:${date}`]: { complete: true } });
  assert.equal(await runDailyCompare(db, date), null);
  db.values[`compare:daily:${date}`] = { complete: false };
  assert.equal((await runDailyCompare(db, date))!.complete, true);
});
test('読み直し完了日が今日でない回は毎日照合を呼ばない', async () => {
  let calls = 0; const fn = async () => { calls++; return null; }; const date = '2026-12-04';
  await runDailyCompareWhenReady({}, '2026-12-03', date, fn); assert.equal(calls, 0);
  await runDailyCompareWhenReady({}, date, date, fn); assert.equal(calls, 1);
});
test('時間上限では未完了で件数を出さない', async () => {
  const result = await calculateCompare(fakeDb({ initial: { startedAt: t0 } }), 0);
  assert.equal(result.complete, false); assert.equal('counts' in result, false);
});
test('同じ SKU に返品と未返品が混ざると、残りの数量を比べる', () => {
  const ok = run({ items: [{ ...item, quantity: 2 }], orders: [order, { ...order, reconciliation_status: 'returned' }] });
  assert.equal(ok.counts['一致'], 1); assert.equal(ok.counts['返品済み'], 1);
  const ng = run({ items: [{ ...item, quantity: 3 }], orders: [order, { ...order, reconciliation_status: 'returned' }] });
  assert.equal(ng.counts['数量の違い'], 1);
});
test('キャンセルと返品済みだけの今の行は、キャンセルとして合う。返品だけはキャンセルにしない', () => {
  const old = { ...head, amazon_updated_at: '2026-12-04T08:00:00Z' };
  assert.equal(run({ heads: [{ ...old, order_status: 'CANCELLED' }], orders: [{ ...order, reconciliation_status: 'canceled' }, { ...order, reconciliation_status: 'returned' }] }).counts['キャンセルの違い'], 0);
  assert.equal(run({ heads: [old], orders: [{ ...order, reconciliation_status: 'returned' }] }).counts['キャンセルの違い'], 0);
});
test('反映の差は対象の状態と有効な行だけを比較し、既存の数を変えない', () => {
 const base=run(); const enriched=run({heads:[{...head,reflection_status:'影：同じ',sales_channel:'Amazon.co.jp'}],janOf:()=> 'different'});
 assert.equal(enriched.complete,true); for(const key of Object.keys(base.counts).filter(k => !k.startsWith("経路：") && !k.startsWith("反映："))) assert.equal(enriched.counts[key],base.counts[key],key);
 assert.equal(enriched.counts['反映：影：同じ'],1); assert.equal(enriched.counts['経路：Amazon.co.jp'],1); assert.equal(enriched.counts['反映の行の違い：JAN'],1);
 for(const status of ['UNSHIPPED','PARTIALLY_SHIPPED','SHIPPED']) assert.equal(run({heads:[{...head,order_status:status}],janOf:()=> 'different'}).counts['反映の行の違い：JAN'],1);
 for(const status of ['PENDING','CANCELLED','UNFULFILLABLE']) assert.equal(run({heads:[{...head,order_status:status}],janOf:()=> 'different'}).counts['反映の行の違い：JAN'],undefined);
 for(const status of ['canceled','returned']) assert.equal(run({orders:[order,{...order,reconciliation_status:status}],janOf:()=> 'different'}).counts['反映の行の違い：JAN'],undefined);
});

test('反映の行の違いは今の違いの一覧に入れず、別の一覧に入れる', () => {
 const base=run(); const enriched=run({heads:[{...head,reflection_status:'影：同じ',sales_channel:'Amazon.co.jp'}],janOf:()=> 'different'});
 assert.equal(enriched.differences.length, base.differences.length);
 assert.deepEqual(enriched.differences.map((d:any)=>d.reasons), base.differences.map((d:any)=>d.reasons));
 assert.equal(enriched.reflectionDifferences.length, 1); assert.deepEqual(enriched.reflectionDifferences[0].flags, ['JAN']);
});

test('JAN group stock comparison and shortage', () => {
  const a = '0753459203170', b = '4988755058858';
  const orders = [{ ...order, jan_code: a }], stocks = [{ ...stock, jan_code: b }];
  const janGroupMap = new Map([[a, 'g'], [b, 'g']]);
  assert.equal(run({ orders, stock: stocks, janGroupMap }).counts['\u5728\u5eab\u4e0d\u8db3'], 0);
  assert.equal(run({ orders, stock: stocks }).counts['\u5728\u5eab\u4e0d\u8db3'], 1);
  assert.equal(run({ orders: [{ ...orders[0], quantity: 2 }], stock: stocks, janGroupMap }).counts['\u5728\u5eab\u4e0d\u8db3'], 1);
  assert.equal(run({ orders, stock: [{...stocks[0], condition_type: '\u4e2d\u53e4'}], janGroupMap }).counts['\u5728\u5eab\u4e0d\u8db3'], 1);
  assert.deepEqual(run(), run({ janGroupMap: new Map() }));
});
