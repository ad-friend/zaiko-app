import { test } from "node:test";
import { strict as assert } from "node:assert";
import { buildIssues, filterIssuesByWatch, sellableDisplay, type Result } from "./products-sellable";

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

test("売れる数の値と状態", () => {
  const row = (sellable: number | null, states: string[]) => ({ sellable, states }) as Result["rows"][number];
  assert.deepEqual(sellableDisplay(row(0, ["計算できた"])), { value: "0", states: ["OK"] });
  assert.deepEqual(sellableDisplay(row(0, ["足りない", "参考"])), { value: "0", states: ["足りない"] });
  assert.equal(sellableDisplay(row(null, ["数なし"])).value, "—");
  assert.equal(sellableDisplay(row(4, ["古い"])).value, "—");
  assert.equal(sellableDisplay(undefined).value, "—");
});



test("監視結果で絞り込み、失敗時は全件出す", () => {
  const row = (jan_code: string, condition: "new" | "used", states: string[]) => ({ jan_code, condition, states, breakdown: { selling: 1, waiting: 0, fba_total: 2 } });
  const data = { unresolved: [{ sku: "s", asin: "a", order_id: "1" }], unmatched: [], not_listed: [], rows: [row("1", "new", ["足りない", "数なし"]), row("1", "used", ["足りない"]), row("2", "new", ["FBAの方が多い"])] } as unknown as Result;
  const issues = buildIssues(data, []);
  const items = [
    { jan: "1", condition: "new", problem: "足りない", status: "30分以上", first_success_at: "2026-12-10T01:05:00Z" },
    { jan: "1", condition: "used", problem: "足りない", status: "正常に戻った", first_success_at: null },
    { jan: "3", condition: "new", problem: "足りない", status: "監視できていません", first_success_at: null },
    { jan: "2", condition: "used", problem: "FBAの方が多い", status: "30分以上", first_success_at: "2026-12-10T01:05:00Z" },
    { jan: "2", condition: "new", problem: "足りない", status: "30分以上", first_success_at: "2026-12-10T01:05:00Z" },
  ];
  const result = filterIssuesByWatch(issues, { ok: true, items });
  assert.deepEqual(result.issues.map(x => x.kind), ["結べない注文", "足りない", "数なし"]);
  assert.equal(result.issues[1].continuedAt, "10:05");
  assert.equal(result.hiddenCount, 1); // 00：FBAの方が多いだけの行は今までどおり直すことに出さない
  assert.equal(result.watchUnavailable, false);
  for (const watch of [undefined, { ok: false, items }, { ok: true, items: null }, { ok: true, items: [{}] }, { ok: true, items: [{ ...items[0], status: "なぞ" }] }, { ok: true, items: [{ ...items[0], first_success_at: null }] }]) {
    const fallback = filterIssuesByWatch(issues, watch);
    assert.deepEqual(fallback.issues, issues);
    assert.equal(fallback.watchUnavailable, true);
    assert.equal(fallback.hiddenCount, 0);
  }
});
