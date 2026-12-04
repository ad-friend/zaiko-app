import { test } from 'node:test';
import { strict as assert } from 'node:assert';
// @ts-ignore Node の試験で直接 TypeScript を読む。
import { runReflection } from '../../lib/amazon-order-reflection-db.ts';
import { readFileSync } from 'node:fs';
const stamp = '2026-12-04T00:00:00Z';
function fake() {
 const head:any = {order_id:'o',order_status:'UNSHIPPED',sales_channel:'Amazon.co.jp',ordered_at:stamp,amazon_updated_at:stamp,seen_at:null};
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
const opts = {mode:'影' as const,guardFrom:'2026-11-30T20:20:00Z',deadline:Date.now()+100000};
test('影は注文に書き込まない',async()=>{const db=fake(); const r=await runReflection(db,opts); assert.equal(r.counts['入れる'],1); assert.equal(db.calls.filter((x:any)=>x[0]==='amazon_orders').length,0); db.head.order_status='CANCELLED'; db.rows.push({reconciliation_status:'pending'}); await runReflection(db,opts); assert.equal(db.calls.filter((x:any)=>x[0]==='amazon_orders').length,0)});
test('heads 更新失敗後の再試行は二重にしない',async()=>{const db=fake(); db.failHead=true; assert.equal((await runReflection(db,{...opts,mode:'入れる'})).failures,1); assert.equal(db.rows.length,1); await runReflection(db,{...opts,mode:'入れる'}); assert.equal(db.rows.length,1); assert.equal(db.head.reflected_updated_at,stamp)});
test('直後の余分な行は二重として記録',async()=>{const db=fake(); db.extra=true; await runReflection(db,{...opts,mode:'入れる'}); assert.equal(db.head.reflection_status,'確認が要る（二重）')});
test('判断中に更新された写しは記録しない',async()=>{const db=fake(); db.change=true; await runReflection(db,opts); assert.equal(db.head.reflected_updated_at,undefined)});
test('日時表記の違いは同じ、実際の更新は数える',async()=>{const db=fake(); db.head.amazon_updated_at='2026-12-04T09:00:00+09:00'; assert.equal((await runReflection(db,opts)).counts['入れる'],1); db.head.amazon_updated_at='2026-12-05T00:00:00Z'; assert.equal((await runReflection(db,opts)).counts['写しが更新中'],1)});
test('期限切れは残数を返す',async()=>{const db=fake(); assert.equal((await runReflection(db,{...opts,deadline:0})).remaining,1)});
test('cron の切替と期限',()=>{const s=readFileSync(new URL('../../app/api/cron/run/route.ts',import.meta.url),'utf8'); assert.match(s,/mirrorStarted \+ 60000/); assert.match(s,/150000/); assert.match(s,/REFLECTION_MODE\s*===\s*["']入れる["']/); assert.match(s,/orders_recent_poll/); assert.match(s,/orders_poll/)});

