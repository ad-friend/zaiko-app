import { test } from 'node:test';
import { strict as assert } from 'node:assert';
// @ts-ignore
import { fetchOrdersMirror } from '../../lib/amazon-order-manual-mirror.ts';
// @ts-ignore
import { runOrdersMirror } from '../../lib/amazon-order-mirror.ts';
// @ts-ignore
import { runReflection } from '../../lib/amazon-order-reflection-db.ts';
const stamp = '2026-12-04T00:00:00Z';
function fake() {
 const head:any = {order_id:'o',order_status:'UNSHIPPED',sales_channel:'AMAZON',ordered_at:stamp,amazon_updated_at:stamp,seen_at:null};
 const items = [{order_id:'o',order_item_id:'a',sku:'s',quantity:1,condition_type:'新品',asin:null}];
 const rows:any[] = []; const calls:any[] = []; let failHead = false, extra = false, change = false;
 const db:any = { head, items, rows, calls, set failHead(v:boolean) {failHead=v}, set extra(v:boolean) {extra=v}, set change(v:boolean) {change=v}, async rpc(){return {data:[{order_id:'o',amazon_updated_at:stamp}],error:null}}, from(table:string) {
  let filters:any[] = [], op='', patch:any, options:any;
  const q:any = { select(_s:any, opts:any){options=opts;return q}, eq(k:any,v:any){filters.push([k,v]);return q}, order(){return q}, in(){return q}, or(){return q},
   async single(){return {data:{...head},error:null}},
   async range(){if (table==='amazon_order_head_items') return {data:items,error:null}; if(table==='amazon_orders') { if(change) head.amazon_updated_at='2026-12-05T00:00:00Z'; return {data:rows.map(x=>({...x})),error:null}; } return {data:[],error:null}},
   update(v:any){op='update';patch=v; calls.push([table,op]);return q},
   async upsert(v:any){calls.push([table,'upsert']); for(const r of v) if(!rows.some(x=>x.amazon_order_id===r.amazon_order_id&&x.sku===r.sku&&x.line_index===r.line_index)) rows.push({...r,id:'id'}); if(extra) rows.push({...v[0],id:'extra',line_index:99}); return {error:null}},
   then(resolve:any){if(op==='update' && table==='amazon_order_heads') {if(failHead){failHead=false;return resolve({error:Error('fail')})} if(filters.every(([k,v])=> k!=='amazon_updated_at'||Date.parse(head[k])===Date.parse(v))) Object.assign(head,patch); } return resolve({error:null,count:options?.head ? rows.length : undefined,data:[]})}
  };return q;
 }}; return db;
}

const input = {startDate:'2026-12-01',endDate:'2026-12-05'};
test('入れるで写し→照合の印→反映を呼び、2回押しても二重に入らない', async()=> {
 const db=fake(); const calls:string[]=[]; const queries:any[]=[];
 const mirrorDb:any={from:()=>({select:()=>({in:async()=>({data:[],error:null})})}),rpc:async(name:string)=>({data:name.endsWith('try_lock')?true:name.endsWith('save')?'\u540c\u3058':null,error:null})};
 const sample={orderId:'o',createdTime:stamp,lastUpdatedTime:stamp,fulfillment:{fulfilledBy:'MERCHANT',fulfillmentStatus:'UNSHIPPED'},orderItems:[{orderItemId:'a',quantityOrdered:1,product:{sellerSku:'s',condition:{conditionType:'NEW'}}}]};
 const deps:any={mode:'\u5165\u308c\u308b',guardFrom:'2026-11-30T20:20:00Z',now:()=>Date.parse('2026-12-10T00:00:00Z'),client:async()=>db,mark:async(_db:any,ids:any)=>{calls.push('mark');assert.deepEqual(ids,['o'])},reflect:async(d:any,o:any)=>{calls.push('reflect');return runReflection(d,{...o,deadline:Date.now()+10000})},mirror:async(window:any)=>{calls.push('mirror');return runOrdersMirror({db:mirrorDb,sp:{},now:()=>Date.parse('2026-12-10T00:00:00Z'),owner:()=> 'owner',conditions:async()=>({listings:new Map(),inventory:new Map()}),search:async(_s:any,q:any)=>{queries.push(q);return {orders:[sample],nextToken:null,throttled:false}}},window)}};
 const a=await fetchOrdersMirror(input,deps); const b=await fetchOrdersMirror(input,deps);
 assert.equal(a.status,200); assert.equal(b.status,200); assert.equal(db.rows.length,1); assert.deepEqual(calls,['mirror','mark','reflect','mirror','mark','reflect']); assert.equal(queries[0].createdAfter,'2026-12-01T00:00:00Z'); assert.equal(queries[0].createdBefore,'2026-12-06T00:00:00Z'); assert.equal(queries[0].lastUpdatedAfter,undefined);
});
test('影なら409を返す',async()=>{const r=await fetchOrdersMirror(input,{mode:'\u5f71'} as any);assert.equal(r.status,409);assert.equal(r.body.error,'\u307e\u3060\u5207\u308a\u66ff\u3048\u3066\u3044\u307e\u305b\u3093')});
