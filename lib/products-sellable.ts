import type { buildSellableStock } from "./sellable-stock-read";
export type Result = Extract<Awaited<ReturnType<typeof buildSellableStock>>, { ok: true }>;
export type IssueKind = "結べない注文" | "未対応" | "出品にない FBA" | "足りない" | "数なし";
export type Issue = { kind: IssueKind; name: string; jan: string; asin: string; sku: string; reason: string; action: string; orders?: string[] };
export function sellableDisplay(row: Result["rows"][number] | undefined) {
  if (!row) return { value: "—", states: [] as string[] };
  const states = row.states.filter(s => s !== "参考").map(s => s === "計算できた" ? "OK" : s);
  return { value: row.sellable == null || row.states.some(s => s === "数なし" || s === "取得できず" || s === "古い") ? "—" : String(row.sellable), states: states.length ? states : ["OK"] };
}
export function buildIssues(data: Result, products: { jan_code: string; product_name: string }[]): Issue[] {
  const names = new Map(products.map(p => [p.jan_code.trim(), p.product_name]));
  const identity = (jan?: string | null, asin?: string | null, sku?: string | null) => ({ name: jan && names.get(jan) || "—", jan: jan || "—", asin: asin || "—", sku: sku || "—" });
  const issues: Issue[] = [];
  const grouped = new Map<string, typeof data.unresolved>();
  data.unresolved.forEach((x, i) => { const key = x.sku ? `sku:${x.sku}` : `missing:${i}`; grouped.set(key, [...(grouped.get(key) ?? []), x]); });
  for (const group of grouped.values()) issues.push({ kind: "結べない注文", ...identity(null, [...new Set(group.map(x => x.asin).filter(Boolean))].join("、"), group[0].sku), reason: "注文を JAN に結べません。SKUマスタや注文の情報・ASINと区分の対応を確認してください。", action: "SKUマスタで SKU と JAN を登録する", orders: group.map(x => x.order_id) });
  for (const x of data.unmatched) issues.push({ kind: "未対応", ...identity(x.jan_code, x.asin, x.sku), reason: x.reason === "対応未確認" ? "SKUマスタ・手入力・カタログのどれからも JAN を決められません。" : x.reason === "区分不明" ? "FBA の新品・中古が分かりません。" : x.reason, action: "出品一覧の該当行の「対応未確認」の JAN 欄に JAN を入力する" });
  for (const x of data.not_listed) issues.push({ kind: "出品にない FBA", ...identity(null, x.asin, x.sku), reason: "FBA 倉庫に数量または注文予約がありますが、取得した出品一覧にこの SKU がありません。", action: "セラーセントラルの在庫で出品を再開するか、返送・廃棄を決める" });
  for (const row of data.rows) {
    const item = identity(row.jan_code);
    const condition = row.condition === "new" ? "新品" : "中古";
    if (row.states.includes("足りない")) issues.push({ kind: "足りない", ...item, reason: `${condition}：販売中 ${row.breakdown.selling} − 注文待ち ${row.breakdown.waiting} − FBA ${row.breakdown.fba_total} ＝ ${row.breakdown.selling - row.breakdown.waiting - (row.breakdown.fba_total ?? 0)}`, action: "在庫の数・注文を確かめる" });
    if (row.states.includes("数なし")) issues.push({ kind: "数なし", ...item, reason: `${condition}：${row.reason || "数を確定できません"}`, action: "在庫・注文・出品の区分を確かめる" });
  }
  return issues;
}
