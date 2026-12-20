import { strict as assert } from "node:assert";
import { test } from "node:test";
// @ts-ignore Node type stripping
import { findSingleStock, canAutoAllocateSingle } from "../lib/reconcile-single-stock.ts";
const pairs = [["0753459203170","4988755058858"],["4988755075435","0889523045879"],["0810074846288","4943508304934"],["0810074845359","4943508305016"]];
function fake(pair: string[], stock: any[], mode: "group" | "none" | "error") {
  const calls: any[] = [];
  return { calls, from(table: string) {
    let jan = "", selected: string[] = [];
    const q: any = { select: () => q, eq: (key: string, value: string) => { if (table === "inbound_items" && key === "jan_code") { jan = value; calls.push(["eq", value]); } return q; },
      in: (_key: string, values: string[]) => { selected = values; calls.push(["in", values]); return q; }, is: () => q,
      maybeSingle: async () => table === "jan_group_jans" ? (mode === "error" ? {error: new Error("offline")} : {data: mode === "none" ? null : {group_id:"g"}}) : {data:{active:true}},
      or: async () => ({data: stock.filter(row => (selected.length ? selected.includes(row.jan_code) : row.jan_code === jan))}),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({data:pair.map(jan => ({jan}))}).then(resolve) };
    return q;
  }};
}
for (const pair of pairs) for (const jan of pair) test(`単品 ${jan}: 同区分 FIFO と不足`, async () => {
  const stock = [
    {id:3, jan_code:jan, condition_type:"new", created_at:"2024-02-01", order_id:null},
    {id:2, jan_code:pair.find(j => j !== jan), condition_type:"new", created_at:"2024-01-01", order_id:null},
    {id:1, jan_code:jan, condition_type:"used", created_at:"2023-01-01", order_id:null},
    {id:4, jan_code:jan, condition_type:"new", created_at:"2022-01-01", order_id:"other"},
  ];
  const result = await findSingleStock(fake(pair,stock,"group"),jan,"order","new");
  assert.deepEqual(result.matching.map(r=>r.id),[2,3]);
  assert.equal(canAutoAllocateSingle("new",1,result.matching.length),true);
  assert.equal(canAutoAllocateSingle("new",3,result.matching.length),false);
  assert.deepEqual((await findSingleStock(fake(pair,stock,"group"),jan,"order","used")).matching.map(r=>r.id),[1]);
  for (const mode of ["none","error"] as const) {
    const db = fake(pair,stock,mode);
    assert.deepEqual((await findSingleStock(db,jan,"order","new")).matching.map(r=>r.id),[3]);
    assert.deepEqual(db.calls, [["eq",jan]]);
  }
});
test("中古は候補が1件のときだけ自動", () => {
  assert.equal(canAutoAllocateSingle("used",1,1),true);
  assert.equal(canAutoAllocateSingle("used",1,2),false);
  assert.equal(canAutoAllocateSingle("used",2,1),false);
});
