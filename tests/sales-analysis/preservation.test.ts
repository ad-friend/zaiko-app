import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import ts from "typescript";
const before = JSON.parse(readFileSync("tests/sales-analysis/before.json", "utf8")) as Record<string, string>;
const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
function sections(text: string) {
  const source = ts.createSourceFile("page.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), result: string[] = [];
  const visit = (node: ts.Node) => { if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "section") result.push(node.getText(source)); ts.forEachChild(node, visit); };
  visit(source); return result;
}
test("新4表はanon SELECTのみ・サービスキーはサーバー専用の参照だけ", () => {
  for (const file of ["migration_sales_traffic_daily.sql", "migration_sales_traffic_asin_totals.sql", "migration_google_trends_daily.sql", "migration_sale_events.sql"]) {
    const sql = read(`docs/${file}`); assert.match(sql, /ENABLE ROW LEVEL SECURITY/); assert.match(sql, /FOR SELECT TO anon USING \(true\)/); assert.doesNotMatch(sql, /FOR (?:ALL|INSERT|UPDATE|DELETE)\b/);
  }
  for (const file of ["components/WeeklyHighlights.tsx", "components/SalesAnalysisChart.tsx"]) { const text = read(file); assert.doesNotMatch(text, /supabase-server|sales-traffic-sync|SUPABASE_SERVICE_ROLE_KEY/); }
});

test("画面は在庫調整を1つ表示し、売上分析を当月の数字より前に置く", () => {
  const current = read("app/dashboard/page.tsx");
  assert.ok(!current.includes("<DashboardNotices"));
  assert.equal(current.split("<QuickInventoryAdjustment />").length, 2);
  assert.ok(current.indexOf("<SalesAnalysisChart") >= 0);
  assert.ok(current.indexOf("<SalesAnalysisChart") < current.indexOf("③ 当月の数字"));
});