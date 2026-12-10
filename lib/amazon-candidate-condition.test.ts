import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionTypeOrFilter } from "./amazon-candidate-condition";
import { normalizeOrderCondition, normalizeStockCondition } from "./amazon-condition-match";

test("中古注文の通常候補は中古だけに絞る", () => {
  const condition = normalizeOrderCondition("Used");
  assert.equal(condition, "used");
  assert.equal(conditionTypeOrFilter(condition!), "condition_type.ilike.used%,condition_type.eq.中古");
  assert.equal(normalizeStockCondition("新品"), "new");
});
test("区分違い検索は反対の区分に絞る", () => {
  const condition = normalizeOrderCondition("Used");
  assert.equal(conditionTypeOrFilter(condition === "used" ? "new" : "used"), "condition_type.ilike.new%,condition_type.eq.新品");
});
