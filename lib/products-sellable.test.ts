import { test } from "node:test";
import { strict as assert } from "node:assert";
import { buildIssues, type Result } from "./products-sellable";

test("直すことを種類ごとに組み立て、SKUで注文をまとめる", () => {
  const data = { unresolved: [{ sku: "sku", asin: "asin", order_id: "1" }, { sku: "sku", asin: "asin", order_id: "2" }], unmatched: [{ sku: "s", asin: null, jan_code: "123", reason: "対応未確認" }], not_listed: [{ sku: "f", asin: null }], rows: [{ jan_code: "123", condition: "new", states: ["足りない", "数なし"], reason: "区分が違う", breakdown: { selling: 1, waiting: 2, fba_total: 1 } }] } as unknown as Result;
  const issues = buildIssues(data, [{ jan_code: "123", product_name: "架空商品" }]);
  assert.deepEqual(issues.map(x => x.kind), ["結べない注文", "未対応", "出品にない FBA", "足りない", "数なし"]);
  assert.deepEqual(issues[0].orders, ["1", "2"]);
  assert.equal(issues[0].name, "—");
  assert.equal(issues[1].name, "架空商品");
  assert.match(issues[3].reason, /＝ -2/);
  assert.equal(buildIssues({ unresolved: [], unmatched: [], not_listed: [], rows: [] } as unknown as Result, []).length, 0);
});
