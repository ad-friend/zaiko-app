import { strict as assert } from "node:assert";
import { test } from "node:test";
// @ts-expect-error Node type stripping
import { parseAmazonSalesRange } from "./amazon-sales-range.ts";

test("JST の日付を半開の UTC 範囲に変換する", () => {
  assert.deepEqual(parseAmazonSalesRange("2024-02-29", "2024-03-01"), {
    from: "2024-02-29", to: "2024-03-01", startIso: "2024-02-28T15:00:00.000Z", endIso: "2024-02-29T15:00:00.000Z",
  });
});
test("不正な日付、逆順、366日超を拒否する", () => {
  for (const [from, to] of [[null, "2024-01-01"], ["2023-02-29", "2023-03-01"], ["2024-1-01", "2024-02-01"], ["2024-01-01", "2024-01-01"], ["2024-01-02", "2024-01-01"], ["2024-01-01", "2025-01-02"]]) assert.equal(parseAmazonSalesRange(from, to), null);
  assert.ok(parseAmazonSalesRange("2024-01-01", "2025-01-01"));
});
