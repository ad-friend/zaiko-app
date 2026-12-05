import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateSellableStock, resolveOrderJan, type FbaFields, type OrderLine } from "./sellable-stock";
const time = "2026-12-05T03:00:00Z";
const zero: FbaFields = { sellable: 0, inbound_working: 0, inbound_shipped: 0, inbound_receiving: 0, reserved_other: 0, reserved_customer_order: 0, unfulfillable: 0, researching: 0, total: 0 };
const line = (order_id: string, required = 1, linked = 0, jan_code = "A", condition: "new" | "used" = "new"): OrderLine => ({ order_id, jan_code, condition, required, linked });
function run(selling = 10, f: Partial<FbaFields> = {}, orders: OrderLine[] = [], extra: { inspecting?: number; response?: Record<string, unknown>; mirror?: { success_at: string | null; has_w: boolean } } = {}) {
  const item = { jan_code: "A", condition: "new", state: "ok", reason: null, ...zero, ...f };
  return calculateSellableStock({ stocks: [{ jan_code: "A", condition: "new", selling, inspecting: extra.inspecting ?? 0 }], orders, fba: { version: 1, status: "ok", fetched_at: time, items: [item], unmatched: [], not_listed: [], mappings: [], ...extra.response }, mirror: extra.mirror ?? { success_at: time, has_w: true }, now: time });
}
test("計画の計算例", () => {
  const cases: [number, Partial<FbaFields>, OrderLine[], number, string, number?][] = [
    [10, {}, [], 10, "計算できた"], [10, {}, [line("x",2)], 8, "計算できた"],
    [10, {sellable:4,inbound_working:2}, [], 4, "計算できた"], [9, {sellable:5,reserved_customer_order:1}, [], 4, "計算できた"],
    [10, {sellable:5}, [line("x")], 4, "計算できた"], [10, {sellable:2,unfulfillable:1,researching:1}, [], 6, "計算できた"],
    [3, {sellable:5}, [], 0, "FBAの方が多い"], [1, {}, [line("x",3)], 0, "足りない"], [3, {sellable:4}, [], 0, "足りない", 1],
    [10, {inbound_working:1,inbound_shipped:2,inbound_receiving:3,reserved_other:1}, [], 3, "計算できた"],
  ];
  for (const [selling, f, orders, expected, status, inspecting] of cases) {
    const row = run(selling, f, orders, {inspecting}).rows[0]; assert.equal(row.sellable, expected); assert.equal(row.status, status);
  }
});
test("注文ごとに集計し、在庫を一度だけ引く", () => {
  assert.equal(run(10, {}, [line("x",1,1), line("x",1,1)]).rows[0].breakdown.waiting, 1);
  assert.equal(run(10, {}, [line("x",1,1), line("y")]).rows[0].breakdown.waiting, 1);
  assert.equal(run(10, {}, [line("x",1,0), line("x",1,1,"B")]).rows.find(x => x.jan_code === "B")?.breakdown.waiting, 0);
  assert.equal(run(10, {}, [line("x",1,0), line("x",1,1,"A","used")]).rows[0].breakdown.waiting, 1);
  assert.equal(run(10, {}, [line("x",1,1), line("x",1,1)]).rows[0].breakdown.waiting, 1);
  assert.equal(run(10, {}, [line("x",1,1)]).rows[0].breakdown.waiting, 0);
  assert.equal(run(10, {}, [line("x",2,0)]).rows[0].breakdown.waiting, 2);
});
test("SKU、手入力、カタログの順とセット", () => {
  const mappings = [{ asin:"asin", condition:"new" as const, jan_code:"C", source:"catalog" as const }, { asin:"asin", condition:"new" as const, jan_code:"M", source:"manual" as const }];
  const sku = [{sku:"s",jan_code:"A",quantity:2},{sku:"s",jan_code:"B",quantity:1}];
  assert.deepEqual(resolveOrderJan("s","asin","new",sku,mappings), [{jan_code:"A",quantity:2},{jan_code:"B",quantity:1}]);
  assert.equal(resolveOrderJan("other","asin","new",sku,mappings)[0].jan_code, "M");
  assert.equal(resolveOrderJan("other","asin","new",sku,mappings.slice(0,1))[0].jan_code, "C");
  assert.deepEqual(resolveOrderJan("other","asin","used",sku,mappings), []);
});
test("未対応、出品なし、区分違い", () => {
  const unmatched = [{sku:"s",asin:null,quantity:1,reason:"未対応"},{sku:"t",asin:null,quantity:1,reason:"未対応"}];
  const ref = run(10,{sellable:4},[line("x",2)],{response:{unmatched}}); assert.equal(ref.rows[0].sellable,4); assert.equal(ref.unmatched_count,2); assert.equal(ref.rows[0].status,"参考");
  assert.equal(run(3,{sellable:5},[],{response:{unmatched}}).rows[0].status,"FBAの方が多い");
  const absent = run(10,{},[],{response:{not_listed:[{sku:"s",asin:"a",quantity:1,reserved_customer_order:0}],mappings:[{asin:"a",condition:"new",jan_code:"A",source:"manual"}]}}); assert.equal(absent.rows[0].sellable,null);
  const opposite = run(3,{},[],{response:{items:[{jan_code:"A",condition:"used",state:"ok",reason:null,...zero}]}}); assert.equal(opposite.rows[0].reason,"区分が違う");
});
test("取得失敗、古い時刻、形の誤りと写し", () => {
  for (const response of [{status:"not_fetched"},{items:"bad"},{mappings:undefined},{fetched_at:"invalid"}]) assert.equal(run(10,{},[],{response}).rows[0].status,"取得できず");
  assert.equal(run(10,{},[],{response:{fetched_at:"2026-12-04T01:59:59Z"}}).rows[0].status,"古い");
  assert.equal(run(10,{},[],{response:{fetched_at:"2026-12-04T02:00:00Z"}}).rows[0].status,"計算できた");
  assert.equal(run(10,{},[],{mirror:{success_at:time,has_w:false}}).rows[0].sellable,null);
  assert.equal(run(10,{},[],{mirror:{success_at:"2026-12-05T02:29:59Z",has_w:true}}).rows[0].status,"古い");
  const row = run(3,{sellable:5},[],{response:{status:"not_fetched"}}).rows[0]; assert.equal(row.sellable,null);
});
