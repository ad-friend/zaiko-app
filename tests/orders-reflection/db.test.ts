import { test } from 'node:test';
import { strict as assert } from 'node:assert';
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { runReflection } from '../../lib/amazon-order-reflection-db.ts';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
// @ts-ignore Node で直接読むための TypeScript の拡張子つき import
import * as reflectionPlan from '../../lib/amazon-order-reflection.ts';
// @ts-ignore Node で直接読むための TypeScript の拡張子つき import
import * as localJan from '../../lib/amazon-order-local-jan.ts';
const stamp = '2026-12-04T00:00:00Z';
function fake() {
 const head:any = {order_id:'o',order_status:'UNSHIPPED',sales_channel:'AMAZON',ordered_at:stamp,amazon_updated_at:stamp,seen_at:null};
 const items = [{order_id:'o',order_item_id:'a',sku:'s',quantity:1,condition_type:'新品',asin:null}];
 const rows:any[] = []; const calls:any[] = []; const inventory:any[] = []; const released:number[] = []; let failHead = false, failCancel = false, extra = false, change = false;
 const db:any = { head, items, rows, calls, inventory, released, set failCancel(v:boolean) {failCancel=v}, set failHead(v:boolean) {failHead=v}, set extra(v:boolean) {extra=v}, set change(v:boolean) {change=v}, async rpc(){return {data:[{order_id:'o',amazon_updated_at:stamp}],error:null}}, from(table:string) {
  let filters:any[] = [], op='', patch:any, options:any;
  const q:any = { select(_s:any, opts:any){options=opts;return q}, eq(k:any,v:any){filters.push([k,v]);return q}, order(){return q}, in(){return q}, or(){return q},
   async single(){return {data:{...head},error:null}},
   async range(){if (table==='amazon_order_head_items') return {data:items,error:null}; if(table==='amazon_orders') { if(change) head.amazon_updated_at='2026-12-05T00:00:00Z'; return {data:rows.map(x=>({...x})),error:null}; } return {data:[],error:null}},
   update(v:any){op='update';patch=v; calls.push([table,op]);return q},
   async upsert(v:any){calls.push([table,'upsert']); for(const r of v) if(!rows.some(x=>x.amazon_order_id===r.amazon_order_id&&x.sku===r.sku&&x.line_index===r.line_index)) rows.push({...r,id:'id'}); if(extra) rows.push({...v[0],id:'extra',line_index:99}); return {error:null}},
   then(resolve:any){if(op==='update' && table==='inbound_items') {const matched=inventory.filter(x=>filters.every(([k,v])=>x[k]===v)); released.push(matched.length); matched.forEach(x=>Object.assign(x,patch));} if(op==='update' && table==='amazon_orders' && patch.reconciliation_status==='canceled') {if(failCancel){failCancel=false;return resolve({error:Error('cancel update failed')})} rows.filter(x=>filters.every(([k,v])=>x[k]===v)).forEach(x=>Object.assign(x,patch));} if(op==='update' && table==='amazon_order_heads') {if(failHead){failHead=false;return resolve({error:Error('fail')})} if(filters.every(([k,v])=> k!=='amazon_updated_at'||Date.parse(head[k])===Date.parse(v))) Object.assign(head,patch); } return resolve({error:null,count:options?.head ? rows.length : undefined,data:[]})}
  };return q;
 }}; return db;
}
const opts = {mode:'影' as const,guardFrom:'2026-11-30T20:20:00Z',deadline:Date.now()+100000};
test('影は注文に書き込まない',async()=>{const db=fake(); const r=await runReflection(db,opts); assert.equal(r.counts['入れる'],1); assert.equal(db.calls.filter((x:any)=>x[0]==='amazon_orders').length,0); db.head.order_status='CANCELLED'; db.rows.push({reconciliation_status:'pending'}); await runReflection(db,opts); assert.equal(db.calls.filter((x:any)=>x[0]==='amazon_orders').length,0)});
test('heads 更新失敗後の再試行は二重にしない',async()=>{const db=fake(); db.failHead=true; assert.equal((await runReflection(db,{...opts,mode:'入れる'})).failures,1); assert.equal(db.rows.length,1); await runReflection(db,{...opts,mode:'入れる'}); assert.equal(db.rows.length,1); assert.equal(db.head.reflected_updated_at,stamp)});
test('直後の余分な行は二重として記録',async()=>{const db=fake(); db.extra=true; await runReflection(db,{...opts,mode:'入れる'}); assert.equal(db.head.reflection_status,'確認が要る（二重）')});
test('判断中に更新された写しは記録しない',async()=>{const db=fake(); db.change=true; await runReflection(db,opts); assert.equal(db.head.reflected_updated_at,undefined)});
test('日時表記の違いは同じ、実際の更新は数える',async()=>{const db=fake(); db.head.amazon_updated_at='2026-12-04T09:00:00+09:00'; assert.equal((await runReflection(db,opts)).counts['入れる'],1); db.head.amazon_updated_at='2026-12-05T00:00:00Z'; assert.equal((await runReflection(db,opts)).counts['写しが更新中'],1)});
test('期限切れは残数を返す',async()=>{const db=fake(); assert.equal((await runReflection(db,{...opts,deadline:0})).remaining,1)});
test('cron の切替と期限',()=>{const s=readFileSync(new URL('../../app/api/cron/run/route.ts',import.meta.url),'utf8'); assert.match(s,/mirrorStarted \+ 190000/); assert.match(s,/150000/); assert.match(s,/REFLECTION_MODE\s*===\s*["']入れる["']/); assert.match(s,/orders_recent_poll/); assert.match(s,/orders_poll/)});


// Load the real cancellation path with the shared Supabase client replaced by the fake.
function reflectionWithFakeCancellation(db:any) {
 const load=(file:string, deps:Record<string,any>)=>{
  const source=readFileSync(new URL(`../../lib/${file}.ts`,import.meta.url),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const exports:any={}; vm.runInNewContext(code,{exports,require:(name:string)=>{if(!(name in deps)) throw Error(`unexpected import: ${name}`);return deps[name]},Date,Promise}); return exports;
 };
 const release=load('amazon-order-inventory-release',{'@/lib/supabase':{supabase:db},'@/lib/inbound-stock-status':{STOCK_STATUS_RETURN_INSPECTION:'return_inspection'}});
 const cancellation=load('amazon-cancellation',{'@/lib/supabase':{supabase:db},'@/lib/amazon-order-reconciliation-status':{AMAZON_ORDER_STATUS_CANCELED:'canceled'},'@/lib/amazon-order-inventory-release':release});
 let calls=0; const wrapped={handleOrderCancellation:async (...args:any[])=>{calls++;return cancellation.handleOrderCancellation(...args)}};
 const reflection=load('amazon-order-reflection-db',{'./amazon-order-reflection.ts':reflectionPlan,'./amazon-order-local-jan.ts':localJan,'./amazon-cancellation':wrapped});
 return {run:reflection.runReflection,get calls(){return calls}};
}
test('cancellation retries after partial failure and protects returns',async()=>{
 const db=fake(); db.head.order_status='CANCELLED'; db.rows.push({amazon_order_id:'o',reconciliation_status:'pending'}); db.inventory.push({order_id:'o',settled_at:stamp}); db.failCancel=true;
 const reflection=reflectionWithFakeCancellation(db);
 const first=await reflection.run(db,{...opts,mode:'\u5165\u308c\u308b'});
 assert.equal(reflection.calls,1); assert.equal(first.failures,1); assert.equal(first.counts['\u30ad\u30e3\u30f3\u30bb\u30eb'],undefined); assert.equal(db.head.reflected_updated_at,undefined); assert.equal(db.inventory[0].order_id,null); assert.equal(db.rows[0].reconciliation_status,'pending');
 const second=await reflection.run(db,{...opts,mode:'\u5165\u308c\u308b'});
 assert.equal(reflection.calls,2); assert.equal(second.failures,0); assert.equal(second.counts['\u30ad\u30e3\u30f3\u30bb\u30eb'],1); assert.deepEqual(db.released,[1,0]); assert.equal(db.rows[0].reconciliation_status,'canceled'); assert.equal(db.head.reflected_updated_at,stamp);
 const returned=fake(); returned.head.order_status='CANCELLED'; returned.rows.push({amazon_order_id:'o',reconciliation_status:'pending'},{amazon_order_id:'o',reconciliation_status:'returned'}); returned.inventory.push({order_id:'o'});
 const guarded=reflectionWithFakeCancellation(returned); const result=await guarded.run(returned,{...opts,mode:'\u5165\u308c\u308b'});
 assert.equal(guarded.calls,0); assert.equal(result.counts['\u78ba\u8a8d\u304c\u8981\u308b'],1); assert.equal(returned.head.reflection_status,'\u78ba\u8a8d\u304c\u8981\u308b\uff08\u8fd4\u54c1\u3068\u30ad\u30e3\u30f3\u30bb\u30eb\uff09'); assert.equal(returned.inventory[0].order_id,'o');
});
