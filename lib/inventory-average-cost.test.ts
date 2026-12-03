import assert from "node:assert/strict";
import { calculateAverageCosts, type CostRow } from "./inventory-average-cost";
import type { SupabaseClient } from "@supabase/supabase-js";

function row(id: number, price: number | null, extra: Partial<CostRow> = {}): CostRow {
  return { id, effective_unit_price: price, jan_code: "A", condition_type: "new", order_id: null, settled_at: null, exit_type: null, stock_status: null, parent_item_id: null, item_kind: "product", ...extra };
}
function result(rows: CostRow[]) { return calculateAverageCosts(rows.filter(r => r.parent_item_id == null), rows.filter(r => r.parent_item_id != null)).costs.map(({condition, count, average, status}) => [condition, count, average, status]); }
const cases: [CostRow[], unknown][] = [
  [[row(1,1000),row(2,1200),row(3,1100)], [["new",3,1100,"確定"]]],
  [[row(1,1000),row(2,400,{condition_type:"used"})], [["new",1,1000,"確定"],["used",1,400,"確定"]]],
  [[row(1,1000),row(2,5000,{order_id:"x"})], [["new",1,1000,"確定"]]],
  [[row(1,1000,{order_id:"x"})], []],
  [[row(1,1000),row(2,9000,{settled_at:"x"})], [["new",1,1000,"確定"]]],
  [[row(1,1000),row(2,3,{stock_status:"return_inspection"}),row(3,3,{stock_status:"disposed"}),row(4,3,{exit_type:"lost"})], [["new",1,1000,"確定"]]],
  [[row(1,2000,{condition_type:"used"}),row(2,1000,{condition_type:"used"})], [["used",2,1500,"確定"]]],
  [[row(1,5000),row(2,800,{parent_item_id:1}),row(3,200,{parent_item_id:2})], [["new",1,6000,"確定"]]],
  [[row(1,462),row(2,462),row(3,1)], [["new",3,925/3,"1円あり"]]],
  [[row(1,1),row(2,1)], [["new",2,1,"1円のみ"]]],
  [[row(1,0),row(2,1000)], [["new",2,1000,"一部不明"]]],
  [[row(1,0)], [["new",1,null,"原価不明"]]],
  [[row(1,5000),row(2,0,{parent_item_id:1})], [["new",1,null,"原価不明"]]],
];
for (const [rows, expected] of cases) assert.deepEqual(result(rows), expected);
assert.deepEqual(result([row(1,.5,{order_id:"  "})]), [["new",1,.5,"1円のみ"]]);
assert.equal(calculateAverageCosts([row(1,1,{condition_type:"?"})], []).unknown_condition_count, 1);
assert.deepEqual(result([row(1,null),row(2,1,{effective_unit_price:"bad"})]), [["new",2,null,"原価不明"]]);
assert.throws(() => calculateAverageCosts([row(1,1)], [row(1,1,{parent_item_id:1})]));

function fake(rows: CostRow[], failAt = 0, mutate = false): SupabaseClient {
  let calls = 0;
  return { from: () => {
    let last = 0, parts = false, root = false;
    const q = {
      select: () => q, order: () => q, limit: () => q,
      gt: (_: string, n: number) => { last = n; return q; },
      is: (key: string) => { if (key === "parent_item_id") root = true; return q; },
      not: () => { parts = true; return q; },
      then: (resolve: (v: unknown) => void) => {
        calls++;
        if (calls === failAt) return resolve({ data: null, error: new Error("page failed") });
        const data = rows.filter(r => r.id > last && (root ? r.parent_item_id == null && !r.settled_at && !r.exit_type : parts && r.parent_item_id != null)).sort((a,b) => a.id-b.id).slice(0,1000).map(r => ({...r}));
        if (mutate && calls === 1) rows[0].settled_at = "now";
        resolve({ data, error: null });
      },
    }; return q;
  }} as unknown as SupabaseClient;
}
async function main() {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test";
  const { readCosts, costsResponse } = await import("./inventory-average-cost");
  const rows = Array.from({length:1001}, (_,i) => row(i+1,1));
  assert.equal((await readCosts(fake(rows,0,true))).costs[0].count, 1001);
  const assembly = [row(1,10), ...Array.from({length:1001}, (_,i) => row(i+2,1,{parent_item_id:1,settled_at:"yes"}))];
  assert.equal((await readCosts(fake(assembly))).costs[0].average, 1011);
  assert.equal((await readCosts(fake([row(1, 10), row(2, 99, {parent_item_id: 999}), row(3, 5, {parent_item_id: 1})]))).costs[0].average, 15);
  assert.throws(() => calculateAverageCosts([row(1, 1)], [row(2, 1, {parent_item_id: 1}), row(1, 1, {parent_item_id: 2})]));
  assert.throws(() => calculateAverageCosts([row(1, 1)], [row(2, 1, {parent_item_id: 1}), row(2, 1, {parent_item_id: 1})]));
  assert.equal((await costsResponse(fake([row(1, 1), row(2, 1, {parent_item_id: 1}), row(1, 1, {parent_item_id: 2})]))).status, 500);
  const failure = await costsResponse(fake(Array.from({length:1001}, (_,i) => row(i+1,1)),2));
  assert.equal(failure.status, 500);
  console.log("13 examples, 4 boundary checks, 7 reading and error checks passed");
}
main().catch(e => { console.error(e); process.exit(1); });
