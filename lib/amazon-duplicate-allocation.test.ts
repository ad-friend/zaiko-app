import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { allocateDuplicateOrder } from './amazon-duplicate-allocation';
type Row = { id:number; parent_item_id:number|null; order_id:string|null; jan_code:string; condition_type:string; created_at:string; settled_at:null };
function setup(n:number, existing=0, race=0, child=false) {
 const rows:Row[] = Array.from({length:n},(_,i)=>({id:i+1,parent_item_id:null,order_id:i<existing?'A':null,jan_code:'J',condition_type:'new',created_at:`2020-01-${String(i+1).padStart(2,'0')}`,settled_at:null}));
 if(child) rows.push({id:100,parent_item_id:existing+1,order_id:null,jan_code:'J',condition_type:'new',created_at:'2020-01-01',settled_at:null});
 let updates=0;
 const client={from(table:string) { let patch:Record<string,unknown>|null=null; let head=false; const filters:Array<(r:Row)=>boolean>=[]; const q={select(_s:string,opts?:{head?:boolean}) {head=!!opts?.head;return q},update(v:Record<string,unknown>){patch=v;return q},eq(k:keyof Row,v:unknown){if(table==='inbound_items') filters.push(r=>r[k]===v);return q},is(k:keyof Row,v:unknown){filters.push(r=>r[k]===v);return q},in(k:keyof Row,v:unknown[]){filters.push(r=>v.includes(r[k]));return q},or(){return q},then(resolve:(v:unknown)=>void){if(table==='sku_mappings') return resolve({data:[{sku:'S',jan_code:'J',quantity:1}],error:null}); if(patch?.order_id==='A' && ++updates===race){const r=rows.find(x=>filters.every(f=>f(x)));if(r) r.order_id='B'} const hit=rows.filter(r=>filters.every(f=>f(r)));if(patch) hit.forEach(r=>Object.assign(r,patch));resolve({data:head?null:hit.map(r=>({...r})),count:head?hit.length:null,error:null})}};return q}} as unknown as SupabaseClient;
 return {rows,client};
}
const lines=(a:number,b:number)=>[a,b].map(quantity=>({sku:'S',jan_code:'J',condition_id:'new',quantity,reconciliation_status:'pending'}));
async function main(){
 for(const [a,b,n] of [[2,3,5],[1,5,6]]) {const x=setup(n);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(a,b))).ok,true);assert.equal(x.rows.filter(r=>r.order_id==='A').length,n)}
 {const x=setup(5,3);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(2,3))).ok,true);assert.equal(x.rows.filter(r=>r.order_id==='A').length,5);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(2,3))).ok,true);assert.equal(x.rows.filter(r=>r.order_id==='A').length,5)}
 {const x=setup(4,3);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(2,3))).ok,false);assert.equal(x.rows.filter(r=>r.order_id==='A').length,3)}
 {const x=setup(5,1,1);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(2,3))).ok,false);assert.equal(x.rows.filter(r=>r.order_id==='A').length,1);assert.equal(x.rows.filter(r=>r.order_id==='B').length,1)}
 {const x=setup(5,1,2,true);assert.equal((await allocateDuplicateOrder(x.client,'A',lines(2,3))).ok,false);assert.equal(x.rows.filter(r=>r.order_id==='A').length,1);assert.equal(x.rows.find(r=>r.id===100)?.order_id,'B')}
 console.log('6 scenarios passed (including repeat)');
} main().catch(e=>{console.error(e);process.exit(1)});
