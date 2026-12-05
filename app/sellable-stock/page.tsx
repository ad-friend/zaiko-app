"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { buildSellableStock } from "@/lib/sellable-stock-read";

type Result = Extract<Awaited<ReturnType<typeof buildSellableStock>>, { ok: true }>;
const time = (value: string | null) => value ? new Date(value).toLocaleString("ja-JP") : "取得なし";
const number = (value: number | null) => value === null ? "—" : value.toLocaleString("ja-JP");
const detailLabels = [["sellable", "販売可"], ["inbound_working", "納品中（作業中）"], ["inbound_shipped", "納品中（発送済み）"], ["inbound_receiving", "納品中（受領中）"], ["reserved_other", "予約（注文以外）"], ["unfulfillable", "販売不可"], ["researching", "調査中"], ["reserved_customer_order", "注文の予約"]] as const;

export default function SellableStockPage() {
  const [data, setData] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const response = await fetch("/api/sellable-stock", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.reason || "データを取得できませんでした");
      setData(result as Result);
    } catch (e) { setData(null); setError(e instanceof Error ? e.message : "データを取得できませんでした"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  const rows = useMemo(() => (data?.rows ?? []).filter(row => {
    const matches = `${row.jan_code} ${row.condition === "new" ? "新品" : "中古"}`.toLowerCase().includes(search.trim().toLowerCase());
    return matches && (filter === "all" || (filter === "missing" ? row.states.some(s => s === "数なし" || s === "取得できず") : row.states.some(s => s === "足りない" || s === "FBAの方が多い")));
  }).sort((a, b) => a.jan_code.localeCompare(b.jan_code) || a.condition.localeCompare(b.condition)), [data, filter, search]);
  const stale = data?.rows.some(row => row.states.includes("古い")) || (data?.error_reason?.includes("古い") ?? false);
  return <main className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold text-slate-900">売れる数</h1><p className="mt-1 text-sm text-slate-500">在庫と注文、FBA の状況を確認できます。</p></div><button type="button" onClick={() => void load()} disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50">読み直す</button></div>
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm" aria-live="polite">
      {loading && <p className="text-slate-600">読み込み中...</p>}
      {error && <p className="rounded bg-red-50 p-3 text-red-700">取得できず：{error}</p>}
      {data && <><div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600"><span>計算：{time(data.calculated_at)}</span><span>注文の写しの成功：{time(data.mirror_success_at)}</span><span>FBA の取得：{time(data.fba_fetched_at)}</span></div>
        {data.error_reason && <p className={`rounded p-3 ${stale && !data.rows.some(r => r.states.includes("取得できず")) ? "bg-amber-50 text-amber-800" : "bg-red-50 text-red-700"}`}>{data.error_reason}{data.fba_reason && `（${data.fba_reason}）`}</p>}
        {stale && <p className="text-sm font-medium text-amber-700">古いデータがあります</p>}
        {data.reference && <p className="text-sm font-medium text-amber-700">参考：未対応 {data.unmatched_count}件、結べない注文 {data.unresolved_count}件</p>}
        {data.unmatched_count > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">未対応 {data.unmatched_count}件の一覧</summary><ul className="mt-2 space-y-1 text-slate-600">{data.unmatched.map((x, i) => <li key={i}>SKU: {x.sku} / ASIN: {x.asin ?? "—"} / 数: {number(x.quantity)} / {x.reason}</li>)}</ul></details>}
        {data.unresolved_count > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">結べない注文 {data.unresolved_count}件の一覧</summary><ul className="mt-2 space-y-1 text-slate-600">{data.unresolved.map((x, i) => <li key={i}>注文: {x.order_id} / SKU: {x.sku ?? "—"} / ASIN: {x.asin ?? "—"} / {x.reason}</li>)}</ul></details>}
      </>}
    </section>
    <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm"><div className="mb-4 flex flex-wrap gap-3"><label className="text-sm text-slate-700">状態 <select value={filter} onChange={e => setFilter(e.target.value)} className="ml-2 rounded-md border border-slate-300 px-3 py-2"><option value="all">全部</option><option value="missing">数なし・取得できず だけ</option><option value="short">足りない・FBA の方が多い だけ</option></select></label><label className="text-sm text-slate-700">検索 <input value={search} onChange={e => setSearch(e.target.value)} placeholder="JAN・新品／中古" className="ml-2 rounded-md border border-slate-300 px-3 py-2" /></label></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="border-b bg-slate-50 text-slate-600"><tr>{["JAN", "区分", "販売中", "検品待ち", "注文待ち", "FBA", "売れる数", "状態（理由）"].map(label => <th key={label} className="px-3 py-3 font-medium">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{rows.map(row => <tr key={`${row.jan_code}-${row.condition}`}><td className="px-3 py-3">{row.jan_code}</td><td className="px-3 py-3">{row.condition === "new" ? "新品" : "中古"}</td><td className="px-3 py-3">{number(row.breakdown.selling)}</td><td className="px-3 py-3">{number(row.breakdown.inspecting)}</td><td className="px-3 py-3">{number(row.breakdown.waiting)}</td><td className="px-3 py-3">{row.breakdown.fba ? <details><summary className="cursor-pointer text-blue-700">{number(row.breakdown.fba_total)}</summary><dl className="mt-2 min-w-48 space-y-1 text-xs text-slate-600">{detailLabels.map(([key, label]) => <div key={key} className="flex justify-between gap-3"><dt>{label}</dt><dd>{number(row.breakdown.fba![key])}</dd></div>)}</dl></details> : "—"}</td><td className="px-3 py-3 text-lg font-bold">{number(row.sellable)}</td><td className="px-3 py-3"><span className={row.states.some(s => s === "取得できず" || s === "数なし") ? "text-red-700" : "text-slate-700"}>{row.states.join("・")}</span>{row.reason && <p className="mt-1 text-xs text-slate-500">{row.reason}</p>}</td></tr>)}</tbody></table>{data && rows.length === 0 && <p className="py-6 text-center text-sm text-slate-500">該当するデータはありません</p>}</div>
    </section>
  </main>;
}
