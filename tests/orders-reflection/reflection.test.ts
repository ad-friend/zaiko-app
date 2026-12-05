import { test } from 'node:test';
import { strict as assert } from 'node:assert';
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { planReflection } from '../../lib/amazon-order-reflection.ts';
const head = { order_id: 'o', order_status: 'UNSHIPPED', sales_channel: 'AMAZON', ordered_at: '2026-12-04T00:00:00Z' };
const item = { order_item_id: 'b', sku: 'sku', quantity: 1, condition_type: '新品', asin: null };
const plan = (h = {}, items = [item], existingRows: any[] = []) => planReflection({ head: { ...head, ...h }, items, existingRows, guardFrom: '2026-11-30T20:20:00Z', janOf: () => '1234567890123' });
test('判断と守り', () => {
 assert.equal(plan({order_status:'PENDING'}).decision, '保留');
 assert.equal(plan({order_status:'UNFULFILLABLE'}).decision, '対象外');
 assert.equal(plan({sales_channel:'other'}).decision, '対象外');
 assert.equal(plan({sales_channel:'NON_AMAZON'}).decision, '対象外');
 assert.equal(plan({sales_channel:'Amazon.co.jp'}).decision, '対象外');
 assert.equal(plan({sales_channel:null}).decision, '対象外');
 assert.equal(plan({}).decision, '入れる');
 assert.equal(plan({seen_at:'x'}).reason, '行が消えた');
 assert.equal(plan({ordered_at:'2020-01-01'}).reason, '古い注文');
 assert.equal(plan({}, [{...item,sku:''}]).reason, 'SKU 空');
 assert.equal(plan({}, [{...item,condition_type:'不明'}]).reason, '新品中古が不明');
 const rows = plan({}, [item,{...item,order_item_id:'a',sku:'used',condition_type:'中古'},{...item,order_item_id:'c',quantity:0}]).rows;
 assert.deepEqual(rows.map(x => [x.sku,x.line_index,x.condition_id,x.jan_code]), [['used',0,'Used','1234567890123'],['sku',1,'New','1234567890123']]);
 const row = {...rows[1],id:'uuid'};
 assert.equal(plan({},[item],[row]).decision,'同じ');
 assert.equal(plan({},[item],[{...row,jan_code:null}]).decision,'埋める');
 assert.equal(plan({},[item],[{...row,quantity:2}]).decision,'確認が要る');
 assert.equal(plan({order_status:'CANCELLED'},[item],[row]).decision,'キャンセル');
 assert.equal(plan({order_status:'CANCELLED'},[item],[{...row,reconciliation_status:'returned'}]).reason,'返品とキャンセル');
 assert.equal(plan({order_status:'CANCELLED'},[item],[{...row,reconciliation_status:'canceled'}]).decision,'同じ');
});
test('数量ゼロだけなら何もしない', () => { assert.equal(plan({}, [{...item, quantity:0}]).decision, '何もしない'); });

