// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST as manual } from '../app/api/amazon/reconcile/manual/route';
import { POST as morning } from '../app/api/amazon/reconcile/route';
const uuid = '00000000-0000-0000-0000-000000000001';
const order = (id=uuid, sku='S', quantity=1, condition_id='new', jan_code='J') => ({id,amazon_order_id:'A',sku,quantity,condition_id,jan_code,reconciliation_status:'pending'});
const stock = (id, jan_code='J', condition_type='new', order_id=null) => ({id,jan_code,condition_type,order_id,parent_item_id:null,settled_at:null,created_at:`2020-01-${String(id).padStart(2,'0')}`});
function fake(orders, items, mappings=[{sku:'S',jan_code:'J',quantity:1,platform:'Amazon'}], race=false) {
 let raced=false;
 const db={amazon_orders:orders,inbound_items:items,sku_mappings:mappings,sales_transactions:[]};
 global.__fakeDb={from(table) {
  let filters=[], patch=null, head=false, single=false, heal=false;
  const q={select(cols,opts){head=!!opts?.head;heal=table==='amazon_orders' && cols.includes('asin') && false;return q},update(v){patch=v;return q},eq(k,v){filters.push(r=>r[k]===v);return q},is(k,v){filters.push(r=>r[k]===v);return q},not(k,op,v){filters.push(r=>r[k]!==v);return q},in(k,v){filters.push(r=>v.includes(r[k]));return q},or(s){if(s==='jan_code.is.null,condition_id.is.null') filters.push(r=>r.jan_code==null || r.condition_id==null);else if(s.startsWith('order_id.is.null')) filters.push(r=>r.order_id==null || r.order_id==='A');return q},order(){return q},limit(){return q},single(){single=true;return q},maybeSingle(){single=true;return q},then(resolve){
   if(race && !raced && table==='inbound_items' && patch?.order_id==='A' && filters.length){const r=items.find(x=>x.id===5);if(r){r.order_id='B';raced=true}}
   const hit=db[table].filter(r=>filters.every(f=>f(r))); if(patch) hit.forEach(r=>Object.assign(r,patch));
   resolve({data:head?null:single?(hit[0]??null):hit.map(r=>({...r})),count:head?hit.length:null,error:null});
  }};return q;
 }};
 return db;
}
async function manualCall(ids){return manual({json:async()=>({amazon_order_id:'A',amazon_order_db_id:uuid,inbound_item_ids:ids})} as never)}
function duplicate(){const orders=[order(uuid,'S',2),order('00000000-0000-0000-0000-000000000002','S',3)];orders.forEach(o=>o.reconciliation_status='manual_required');return orders}
test('manual adds two and preserves three',async()=>{const db=fake(duplicate(),[1,2,3,4,5].map(i=>stock(i,'J','new',i<=3?'A':null)));const r=await manualCall([4,5]);assert.equal(r.status,200);assert.equal((await r.json()).reconciliation_status,'reconciled');assert.deepEqual(db.inbound_items.map(x=>x.order_id),['A','A','A','A','A'])});
test('manual adds one and stays manual',async()=>{const db=fake(duplicate(),[1,2,3,4].map(i=>stock(i,'J','new',i<=3?'A':null)));const r=await manualCall([4]);assert.equal(r.status,200);assert.equal((await r.json()).reconciliation_status,'manual_required');assert.deepEqual(db.inbound_items.map(x=>x.order_id),['A','A','A','A'])});
test('manual rejects already linked stock',async()=>{const db=fake(duplicate(),[1,2,3,4].map(i=>stock(i,'J','new',i<=3?'A':null)));const before=structuredClone(db);const r=await manualCall([1]);assert.equal(r.status,400);assert.deepEqual(db,before)});
test('manual conflict rolls back only new claims',async()=>{const db=fake(duplicate(),[1,2,3,4,5].map(i=>stock(i,'J','new',i<=3?'A':null)),undefined,true);const r=await manualCall([4,5]);assert.equal(r.status,409);assert.deepEqual(db.inbound_items.map(x=>x.order_id),['A','A','A',null,'B'])});
test('manual single row replaces prior stock',async()=>{const o=order();o.reconciliation_status='manual_required';const db=fake([o],[stock(1,'J','new','A'),stock(2)]);const r=await manualCall([2]);assert.equal(r.status,200);assert.deepEqual(db.inbound_items.map(x=>x.order_id),[null,'A']);assert.equal(o.reconciliation_status,'reconciled')});
test('morning single chooses oldest matching stock',async()=>{const o=order();const db=fake([o],[stock(2),stock(1)]);const r=await morning();assert.equal(r.status,200);assert.equal(o.reconciliation_status,'reconciled');assert.deepEqual(db.inbound_items.map(x=>x.order_id),[null,'A'])});
test('morning distinct SKUs select respective stock',async()=>{const a=order(),b=order('00000000-0000-0000-0000-000000000002','T',1,'new','K');const db=fake([a,b],[stock(1),stock(2,'K')],[{sku:'S',jan_code:'J',quantity:1,platform:'Amazon'},{sku:'T',jan_code:'K',quantity:1,platform:'Amazon'}]);const r=await morning();assert.equal(r.status,200);assert.deepEqual([a.reconciliation_status,b.reconciliation_status],['reconciled','reconciled']);assert.deepEqual(db.inbound_items.map(x=>x.order_id),['A','A'])});
test('morning set selects oldest per component',async()=>{const o=order();const db=fake([o],[stock(2),stock(1),stock(3,'K'),stock(4,'K')],[{sku:'S',jan_code:'J',quantity:1,platform:'Amazon'},{sku:'S',jan_code:'K',quantity:1,platform:'Amazon'}]);const r=await morning();assert.equal(r.status,200);assert.equal(o.reconciliation_status,'reconciled');assert.deepEqual(db.inbound_items.map(x=>x.order_id),[null,'A','A',null])});
test('morning used one candidate is allocated',async()=>{const o=order(uuid,'S',1,'used');const db=fake([o],[stock(1,'J','used')]);const r=await morning();assert.equal(r.status,200);assert.equal(o.reconciliation_status,'reconciled');assert.equal(db.inbound_items[0].order_id,'A')});
