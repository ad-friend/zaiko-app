import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const source=fs.readFileSync('app/api/cron/run/route.ts','utf8');
function harness(iso:string, mode:string, response:any={ok:true,body:{rowsUpserted:7,ordersFetched:3,message:'done'}}) {
 const calls:any[]=[]; const db:any[]=[]; let sales=0;
 const supabase={from(table:string){ const chain:any={}; for(const op of ['insert','update','delete','select','limit','eq','lt','gte']) chain[op]=(...args:any[])=>{db.push({table,op,args}); return chain;}; chain.then=(resolve:any)=>resolve({data:table==='cron_jobs'?[{id:'offline-id'}]:[],error:null});return chain;}};
 class FixedDate extends Date { constructor(value?:any){super(value??iso);} static now(){return Date.parse(iso);} }
 const exports:any={};
 const context={exports, Date:FixedDate, console, process:{env:{CRON_SECRET:'offline-test-only'}}, URL, Set, Buffer, setTimeout,
 fetch:async(url:any,options:any)=>{ calls.push({url,options});return {ok:response.ok,text:async()=>typeof response.body==='string'?response.body:JSON.stringify(response.body)};},
 require:(name:string)=>{
 if(name==='next/server')return {NextResponse:{json:(body:any,options:any={})=>({body,status:options.status??200})}};
 if(name==='@/lib/supabase')return {supabase};
 if(name==='@/lib/sales-traffic-sync')return {runSalesTrafficPoll:async()=>{sales++;return {fetched:4,summary:'sales',metrics:{step:'sales'}};}};
 if(name==='@/lib/amazon-order-reflection-config')return {REFLECTION_MODE:mode};
 if(name==='@/lib/app-auth')return {internalAuthHeaders:()=>({})};
 if(name==='iconv-lite')return {default:{}};
 if(name==='@/lib/daily-cleanup')return {runDailyCleanup:async()=>({})};
 if(name.startsWith('@/lib/'))return {};
 if(name==='zlib')return require('node:zlib');
 if(name==='@/lib/amazon-financial-events'||name==='@/lib/cron-continuation-state')return {};
 throw new Error('Unexpected import: '+name);
 }};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 const run=(key:string,auth='Bearer offline-test-only')=>exports.GET({url:'https://offline.invalid/api/cron/run?jobKey='+key+'&reconcile=1',headers:new Headers({authorization:auth,host:'offline.invalid'})});
 return {run,calls,db,sales:()=>sales};
}

for(const key of ['orders_poll','orders_recent_poll']) for(const mode of ['\u5f71','\u5165\u308c\u308b']) test(`cron ${key} ${mode}`,async()=>{
 const h=harness('2026-11-16T00:00:00Z',mode); const r=await h.run(key);
 assert.equal(r.status,200); if(mode==='\u5165\u308c\u308b'){assert.equal(h.calls.length,0);assert.equal(r.body.summary,'\u5207\u66ff\u6e08\u307f\u306e\u305f\u3081\u4f11\u307f');} else {assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/fetch-orders/);}
});
