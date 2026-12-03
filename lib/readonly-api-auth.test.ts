import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isReadonlyApiRequest, readonlyCostsResponse } from "./readonly-api-auth";

function fake(fail = false): SupabaseClient {
  let mappingCalls = 0;
  return { from: (table: string) => {
    let last = 0, platform = "";
    const q = {
      select: () => q, order: () => q, limit: () => q, is: () => q, not: () => q,
      eq: (_: string, value: string) => { platform = value; return q; },
      gt: (_: string, value: number) => { last = value; return q; },
      then: (resolve: (v: unknown) => void) => {
        if (table !== "sku_mappings") return resolve({ data: [], error: null });
        mappingCalls++;
        if (fail && mappingCalls === 2) return resolve({ data: null, error: new Error("private database error") });
        const rows = [
          ...Array.from({ length: 1001 }, (_, i) => ({ id: i + 1, sku: `s${i}`, jan_code: "j", quantity: 2, platform: "Amazon", title: "private" })),
          { id: 1002, sku: "lower", jan_code: "j", quantity: 1, platform: "amazon" },
          { id: 1003, sku: "space", jan_code: "j", quantity: 1, platform: "Amazon " },
        ];
        return resolve({ data: rows.filter(r => r.platform === platform && r.id > last).slice(0, 1000), error: null });
      },
    }; return q;
  } } as unknown as SupabaseClient;
}
async function main() {
  process.env.READONLY_API_KEY = "test-readonly";
  const path = "/api/readonly/costs", auth = "Bearer test-readonly";
  const cases: [string, string, string | null, boolean][] = [
    [path,"GET",auth,true], ...["POST","PUT","DELETE","HEAD","OPTIONS"].map(m => [path,m,auth,false] as [string,string,string,boolean]),
    ...[path+"/",path+"X","/api/readonly/../products","/API/readonly/costs","/api/products","/api/records","/api/sku-mappings","/products"].map(p => [p,"GET",auth,false] as [string,string,string,boolean]),
    ...["Bearer wrong","", "Bearer ","test-readonly", "Bearer test-cron"].map(a => [path,"GET",a,false] as [string,string,string,boolean]),
    [path,"GET",null,false],
  ];
  for (const [p,m,a,expected] of cases) assert.equal(await isReadonlyApiRequest(p,m,a),expected, `${p} ${m} ${a}`);
  for (const key of ["", undefined]) { if (key === undefined) delete process.env.READONLY_API_KEY; else process.env.READONLY_API_KEY = key; assert.equal(await isReadonlyApiRequest(path,"GET",auth),false); }
  process.env.READONLY_API_KEY = "test-readonly";
  for (const a of [null,"Bearer test-cron"]) { const r = await readonlyCostsResponse(fake(),path,"GET",a); assert.equal(r.status,401); assert.deepEqual(await r.json(),{error:"認証に失敗しました"}); }
  const response = await readonlyCostsResponse(fake(),path,"GET",auth);
  assert.equal(response.status,200); assert.equal(response.headers.get("cache-control"),"no-store");
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(),["calculated_at","costs","sku_mappings","unknown_condition_count","version"].sort());
  assert.equal(body.version,1); assert.equal(body.sku_mappings.length,1001);
  assert.deepEqual(body.sku_mappings[0],{sku:"s0",jan_code:"j",quantity:2});
  assert(!JSON.stringify(body).includes("private")); assert(!JSON.stringify(body).includes("lower")); assert(!JSON.stringify(body).includes("space"));
  const failure = await readonlyCostsResponse(fake(true),path,"GET",auth);
  assert.equal(failure.status,500); assert.deepEqual(await failure.json(),{error:"平均原価を取得できませんでした"});
  console.log(`${cases.length + 2} authentication cases, 2 internal authentication cases, 2 response cases passed`);
}
main().catch(e => { console.error(e); process.exit(1); });
