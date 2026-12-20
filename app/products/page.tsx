"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buildIssues, filterIssuesByWatch, sellableDisplay, type IssueKind, type Result } from "@/lib/products-sellable";
import { Pencil, Save, X, Download, Upload, Search, ArrowUp, ArrowDown, ArrowUpDown, Loader2 } from "lucide-react";

type Cost = { jan_code: string; condition: "new" | "used"; count: number; average: number | null; status: string };
type CostsResponse = { costs: Cost[]; calculated_at: string };

type ProductRow = {
  jan_code: string;
  brand: string | null;
  product_name: string;
  model_number: string | null;
  created_at: string;
  current_stock: number;
};

function normalizeProductRow(r: ProductRow & { current_stock?: number | null }): ProductRow {
  const n = Number(r.current_stock);
  return {
    ...r,
    current_stock: Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0,
  };
}

function DocumentIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
  );
}

const inputClass = "flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50 transition-all shadow-sm";
const buttonClass = "inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50 h-10 px-6 py-2 shadow-sm active:scale-[0.98] duration-100";

export default function ProductsPage() {
  const [costs, setCosts] = useState<CostsResponse | null>(null);
  const [costError, setCostError] = useState(false);
  const [rows, setRows] = useState<ProductRow[]>([]);
  const [sellable, setSellable] = useState<Result | null>(null);
  const [sellableError, setSellableError] = useState<string | null>(null);
  const [issueFilter, setIssueFilter] = useState<IssueKind | "全部">("全部");
  const issueView = sellable ? filterIssuesByWatch(buildIssues(sellable, rows), sellable.watch) : null;
  const issues = issueView?.issues ?? [];
  useEffect(() => {
    let active = true;
    fetch("/api/sellable-stock", { cache: "no-store" }).then(async response => {
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.reason || "データを取得できませんでした");
      if (active) setSellable(data as Result);
    }).catch(e => { if (active) setSellableError(e instanceof Error ? e.message : "データを取得できませんでした"); });
    return () => { active = false; };
  }, []);
  const [loading, setLoading] = useState(true);
  const [janCode, setJanCode] = useState("");
  const [brand, setBrand] = useState("");
  const [productName, setProductName] = useState("");
  const [modelNumber, setModelNumber] = useState("");
  const [selectedJanCodes, setSelectedJanCodes] = useState<Set<string>>(new Set());
  const [editingJanCode, setEditingJanCode] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ProductRow | null>(null);
  const [sortConfig, setSortConfig] = useState<{ key: string | null; direction: "asc" | "desc" }>({ key: null, direction: "asc" });
  const [searchTerm, setSearchTerm] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(null);
  const [isInferring, setIsInferring] = useState(false);
  const [groupJan, setGroupJan] = useState<string | null>(null);
  const [group, setGroup] = useState<{ id: string } | null>(null);
  const [members, setMembers] = useState<{ jan: string; product_name?: string; model_number?: string | null }[]>([]);
  const [addJan, setAddJan] = useState("");
  const [groupError, setGroupError] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [candidate, setCandidate] = useState<{ product_name: string; model_number: string | null } | null>(null);
  const [candidateKnown, setCandidateKnown] = useState(false);
  useEffect(() => {
    setCandidate(null); setCandidateKnown(false);
    if (!/^[0-9]{13}$/.test(addJan)) return;
    let live = true;
    fetch(`/api/products?jan=${encodeURIComponent(addJan)}`).then(async r => {
      if (!r.ok) throw new Error("商品情報を取得できませんでした");
      return r.json();
    }).then(data => { if (live) { setCandidate(data); setCandidateKnown(true); } })
      .catch(e => { if (live) setGroupError(e.message); });
    return () => { live = false; };
  }, [addJan]);
  async function loadGroup(jan: string) {
    const response = await fetch(`/api/jan-groups?jan=${encodeURIComponent(jan)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "取得できませんでした");
    setGroup(data.group); setMembers(data.members);
  }
  async function openGroup(jan: string) {
    setGroupJan(jan); setGroup(null); setMembers([]); setAddJan(""); setGroupError(""); setGroupBusy(true);
    try { await loadGroup(jan); } catch (e) { setGroupError(e instanceof Error ? e.message : "取得できませんでした"); }
    finally { setGroupBusy(false); }
  }
  async function changeGroup(removeJan?: string) {
    if (!groupJan) return;
    if (removeJan && !window.confirm(`${members.find(m => m.jan === removeJan)?.product_name || removeJan} を外しますか？`)) return;
    setGroupBusy(true); setGroupError("");
    try {
      const body = removeJan ? { group_id: group?.id, jan: removeJan } : group ? { group_id: group.id, jan: addJan } : { jans: [groupJan, addJan] };
      const response = await fetch("/api/jan-groups", { method: removeJan ? "DELETE" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "保存できませんでした");
      setAddJan(""); await loadGroup(groupJan);
    } catch (e) { setGroupError(e instanceof Error ? e.message : "保存できませんでした"); }
    finally { setGroupBusy(false); }
  }
  const csvInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  const fetchRows = useCallback(async () => {
    try {
      const res = await fetch("/api/products");
      if (res.ok) {
        const data = (await res.json()) as (ProductRow & { current_stock?: number | null })[];
        setRows(data.map(normalizeProductRow));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    let active = true;
    fetch("/api/products/costs").then(async (res) => {
      if (!res.ok) throw new Error("costs failed");
      const data = await res.json() as CostsResponse;
      if (active) setCosts(data);
    }).catch(() => { if (active) setCostError(true); });
    return () => { active = false; };
  }, []);

  const costByKey = new Map(costs?.costs.map((cost) => [JSON.stringify([cost.jan_code, cost.condition]), cost]));
  const sellableByKey = new Map(sellable?.rows.map(row => [JSON.stringify([row.jan_code, row.condition]), row]));
  const sellableCell = (jan: string, condition: "new" | "used") => {
    if (sellableError) return <><span>—</span> <span className="text-red-700 text-xs">取得できず</span></>;
    if (!sellable) return "読込中";
    const row = sellableByKey.get(JSON.stringify([jan.trim(), condition]));
    const display = sellableDisplay(row);
    return <><div className="whitespace-nowrap font-semibold">{display.value} {display.states.map(state => <span key={state} className="rounded bg-slate-100 px-1 text-xs font-normal text-slate-700">{state}</span>)}</div>{row && <details className="text-left text-xs text-slate-600"><summary className="cursor-pointer text-blue-700">内訳</summary><div>販売中 {row.breakdown.selling}</div><div>検品待ち {row.breakdown.inspecting}</div><div>注文待ち {row.breakdown.waiting}</div><details><summary className="cursor-pointer">FBA 合計 {row.breakdown.fba_total ?? "—"}</summary>{row.breakdown.fba && ([['sellable', '販売可'], ['inbound_working', '納品中（作業中）'], ['inbound_shipped', '納品中（発送済み）'], ['inbound_receiving', '納品中（受領中）'], ['reserved_other', '予約（注文以外）'], ['unfulfillable', '販売不可'], ['researching', '調査中'], ['reserved_customer_order', '注文の予約']] as const).map(([key, label]) => <div key={key}>{label} {row.breakdown.fba![key]}</div>)}</details></details>}</>;
  };
  const costCell = (jan: string, condition: "new" | "used") => {
    if (costError) return "取得できず";
    if (!costs) return "読込中";
    const cost = costByKey.get(JSON.stringify([jan.trim(), condition]));
    if (!cost) return "—";
    return <><div className="whitespace-nowrap">{cost.average == null ? "—" : `${Math.round(cost.average).toLocaleString("ja-JP")}円`}</div><div className="whitespace-nowrap text-xs text-slate-500">（販売中{cost.count}個）</div>{cost.status !== "確定" && <span className="rounded bg-amber-100 px-1 text-xs text-amber-800 whitespace-nowrap">{cost.status}</span>}</>;
  };

  const requestSort = (key: string) => {
    setSortConfig((p) => (p.key !== key ? { key, direction: "asc" } : p.direction === "asc" ? { key, direction: "desc" } : { key: null, direction: "asc" }));
  };

  const processedRows = (() => {
    let list = rows;
    const t = searchTerm.trim().toLowerCase();
    if (t)
      list = list.filter((r) =>
        [r.jan_code, r.brand ?? "", r.product_name, r.model_number ?? "", String(r.current_stock)].some((v) =>
          v.toLowerCase().includes(t)
        )
      );
    const { key, direction } = sortConfig;
    if (key) {
      list = [...list].sort((a, b) => {
        if (key === "current_stock") {
          const na = a.current_stock ?? 0;
          const nb = b.current_stock ?? 0;
          return direction === "asc" ? na - nb : nb - na;
        }
        const va = String((a as Record<string, unknown>)[key] ?? "");
        const vb = String((b as Record<string, unknown>)[key] ?? "");
        const c = va.localeCompare(vb, "ja");
        return direction === "asc" ? c : -c;
      });
    }
    return list;
  })();
// 🌟 追加：JANコードからAIで商品情報を引っ張ってくる関数
const handleJanCodeCheck = async (jan: string) => {
  const trimmed = jan.trim();
  if (!trimmed) return;
  
  setIsInferring(true);
  try {
    const res = await fetch("/api/infer-jan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jan: trimmed }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.productName) setProductName(data.productName);
      if (data.brand) setBrand(data.brand);
      if (data.modelNumber) setModelNumber(data.modelNumber);
    }
  } catch (e) {
    console.error("AI取得エラー:", e);
  } finally {
    setIsInferring(false);
  }
};
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!janCode.trim() || !productName.trim()) {
      alert("JANコードと商品名は必須です");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jan_code: janCode.trim(),
          brand: brand.trim() || null,
          product_name: productName.trim(),
          model_number: modelNumber.trim() || null,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "登録に失敗しました");
      }
      setJanCode("");
      setBrand("");
      setProductName("");
      setModelNumber("");
      await fetchRows();
    } catch (e) {
      alert(e instanceof Error ? e.message : "登録に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const escapeCsv = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return s.includes(",") || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const handleCsvExport = () => {
    const h = "jan_code,brand,product_name,model_number,current_stock,created_at";
    const lines = processedRows.map((r) =>
      [r.jan_code, r.brand ?? "", r.product_name, r.model_number ?? "", r.current_stock, r.created_at].map(escapeCsv).join(",")
    );
    const blob = new Blob(["\uFEFF" + [h, ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `products_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const parseCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else inQ = false;
        } else cur += c;
      } else {
        if (c === '"') inQ = true;
        else if (c === ",") {
          out.push(cur);
          cur = "";
        } else cur += c;
      }
    }
    out.push(cur);
    return out;
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSaving(true);
    try {
      const text = await file.text();
      const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) {
        alert("CSVにデータ行がありません");
        return;
      }
      const header = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
      const idx = (name: string) => header.indexOf(name);
      const iJan = idx("jan_code");
      const iName = idx("product_name");
      if (iJan < 0 || iName < 0) {
        alert("CSVの1行目に jan_code と product_name の列が必要です");
        return;
      }
      const iBrand = idx("brand");
      const iModel = idx("model_number");
      const rowObjs: Record<string, unknown>[] = [];
      for (let r = 1; r < lines.length; r++) {
        const cols = parseCsvLine(lines[r]);
        const jan_code = (cols[iJan] ?? "").trim();
        const product_name = (cols[iName] ?? "").trim();
        if (!jan_code || !product_name) continue;
        const o: Record<string, unknown> = { jan_code, product_name };
        if (iBrand >= 0) o.brand = (cols[iBrand] ?? "").trim() || null;
        if (iModel >= 0) o.model_number = (cols[iModel] ?? "").trim() || null;
        rowObjs.push(o);
      }
      if (rowObjs.length === 0) {
        alert("取り込める行がありません");
        return;
      }
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: rowObjs }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "CSV取込に失敗しました");
      }
      await fetchRows();
      alert(`${rowObjs.length} 件取り込みました`);
    } catch (err) {
      alert(err instanceof Error ? err.message : "CSV取込に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const executeDelete = async () => {
    if (selectedJanCodes.size === 0 || !confirm(`${selectedJanCodes.size} 件削除しますか？`)) return;
    setSaving(true);
    try {
      const res = await fetch("/api/products", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jan_codes: Array.from(selectedJanCodes) }),
      });
      if (!res.ok) throw new Error("削除に失敗しました");
      setSelectedJanCodes(new Set());
      await fetchRows();
    } catch (e) {
      alert(e instanceof Error ? e.message : "削除に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!editDraft) return;
    if (!editDraft.product_name.trim()) {
      setToast({ message: "商品名は必須です", variant: "error" });
      return;
    }
    setSaving(true);
    try {
        const res = await fetch("/api/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jan_code: editDraft.jan_code,
          brand: editDraft.brand,
          product_name: editDraft.product_name.trim(),
          model_number: editDraft.model_number,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string }).error || "更新に失敗しました");
      }
      setEditingJanCode(null);
      setEditDraft(null);
      await fetchRows();
      setToast({ message: "商品情報を保存しました", variant: "success" });
    } catch (e) {
      setToast({ message: e instanceof Error ? e.message : "更新に失敗しました", variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  const SortBtn = ({ k, children }: { k: string; children: React.ReactNode }) => (
    <button type="button" onClick={() => requestSort(k)} className="inline-flex items-center gap-1 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 rounded">
      {children}
      {sortConfig.key === k ? (sortConfig.direction === "asc" ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />) : <ArrowUpDown className="h-3.5 w-3.5 opacity-50" />}
    </button>
  );

  return (
    <div className="flex-1 flex flex-col">
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-[100] max-w-sm rounded-lg border px-4 py-3 text-sm shadow-lg ${
            toast.variant === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
          role="status"
        >
          {toast.message}
        </div>
      )}
      <main className="flex-1 py-8 w-full max-w-[min(100%,1900px)] mx-auto px-4 sm:px-6 lg:px-8">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="bg-slate-50/80 px-6 py-4 border-b border-slate-100 shrink-0">
            <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <DocumentIcon className="h-5 w-5 text-primary" />
              商品マスター管理
            </h2>
          </div>

          {/* 新規登録フォーム：PCは横1列、スマホは縦積み */}
          <div className="p-6 border-b border-slate-100 shrink-0">
            <h3 className="text-sm font-semibold text-slate-700 mb-4">新規登録</h3>
            <form onSubmit={handleSubmit} className="flex flex-col gap-4 lg:flex-row lg:flex-wrap lg:items-end">
              <div className="w-full lg:flex-1 lg:min-w-0">
                <label className="text-xs font-semibold text-slate-500 block mb-1">JANコード（必須）</label>
                <input 
                  value={janCode} 
                  onChange={(e) => setJanCode(e.target.value)} 
                  onBlur={() => handleJanCodeCheck(janCode)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault(); // 勝手に保存されるのを防ぐ
                      handleJanCodeCheck(janCode);
                    }
                  }}
                  className={inputClass} 
                  required 
                />
              </div>
              <div className="w-full lg:flex-1 lg:min-w-0">
                <label className="text-xs font-semibold text-slate-500 block mb-1">ブランド（任意）</label>
                <input value={brand} onChange={(e) => setBrand(e.target.value)} disabled={isInferring} className={inputClass} />
              </div>
              <div className="w-full lg:flex-1 lg:min-w-0">
                <label className="text-xs font-semibold text-slate-500 block mb-1">商品名（必須）</label>
                <input 
                  value={productName} 
                  onChange={(e) => setProductName(e.target.value)} 
                  disabled={isInferring} 
                  placeholder={isInferring ? "AIで商品情報を検索中..." : ""}
                  className={inputClass} 
                  required 
                />
              </div>
              <div className="w-full lg:flex-1 lg:min-w-0">
                <label className="text-xs font-semibold text-slate-500 block mb-1">型番（任意）</label>
                <input value={modelNumber} onChange={(e) => setModelNumber(e.target.value)} disabled={isInferring} className={inputClass} />
              </div>
              <div className="w-full lg:w-auto lg:flex-shrink-0">
                <label className="text-xs font-semibold text-slate-500 block mb-1 lg:invisible lg:pointer-events-none">登録</label>
                <button type="submit" disabled={saving || isInferring} className={`${buttonClass} w-full lg:w-auto bg-primary text-white hover:bg-primary/90`}>
                  {saving ? "保存中..." : isInferring ? "検索中..." : "登録"}
                </button>
              </div>
            </form>
          </div>

          <section className="m-6 rounded-xl border border-blue-200 bg-blue-50/40 p-4" aria-live="polite">
            <h3 className="font-bold text-slate-800">直すこと {sellable && `${issues.length}件`}</h3>
            <p className="mt-1 text-sm text-slate-600">ここの件数があるあいだは、注文待ちや FBA の数が一部の商品に入っていないことがあります。</p>
            {issueView?.watchUnavailable && <p className="mt-2 text-sm text-amber-800">監視の記録が読めません（Amazon管理アプリが止まっている可能性）。今は全部を出しています。</p>}
            {!!issueView?.hiddenCount && <p className="mt-2 text-xs text-slate-600">出たばかりのズレ {issueView.hiddenCount}件は30分たつまで出しません</p>}
            {sellable?.error_reason && <p className="mt-3 text-red-700">{sellable.error_reason}{sellable.fba_reason && `（${sellable.fba_reason}）`}</p>}
            {sellableError ? <p className="mt-3 text-red-700">取得できず：{sellableError}</p> : !sellable ? <p className="mt-3">読み込み中...</p> : issues.length === 0 ? <p className="mt-3">直すことはありません</p> : <details className="mt-3" open><summary className="cursor-pointer text-blue-700">一覧を見る</summary>
              <div className="my-3 flex flex-wrap gap-2">{(["全部", "結べない注文", "未対応", "出品にない FBA", "足りない", "数なし"] as const).map(kind => <button type="button" key={kind} onClick={() => setIssueFilter(kind)} aria-pressed={issueFilter === kind} className={`rounded-full border px-3 py-1 text-sm ${issueFilter === kind ? "bg-blue-700 text-white" : "bg-white text-slate-700"}`}>{kind}</button>)}</div>
              <div className="overflow-x-auto"><table className="w-full min-w-[850px] text-left text-sm"><thead><tr>{["種類", "何の商品か", "なぜ", "どこで何をすれば直るか"].map(x => <th className="p-2" key={x}>{x}</th>)}</tr></thead><tbody>{issues.filter(x => issueFilter === "全部" || x.kind === issueFilter).map((x, i) => <tr key={i} className="border-t border-blue-100 align-top"><td className="p-2">{x.kind}{x.orders && ` ${x.orders.length}件`}{x.orders && <details><summary className="cursor-pointer text-blue-700">注文番号</summary>{x.orders.map((id, n) => <div key={n}>{id || "—"}</div>)}</details>}</td><td className="p-2">{x.name}<br />JAN: {x.jan}<br />ASIN: {x.asin}<br />SKU: {x.sku}</td><td className="p-2">{x.reason}{x.continuedAt && <div>続いている：{x.continuedAt} から</div>}</td><td className="p-2">{x.kind === "結べない注文" ? <a className="text-blue-700 underline" href="/sku">{x.action}</a> : x.kind === "未対応" ? <a className="text-blue-700 underline" href="https://m03-kanri.m03-research.workers.dev">{x.action}</a> : x.action}</td></tr>)}</tbody></table></div>
            </details>}
          </section>

          {/* リストツールバー（CSV取込は空一覧時も利用可能） */}
          {!loading && (
            <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b border-slate-100 bg-white shrink-0">
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedJanCodes.size === processedRows.length && processedRows.length > 0}
                    onChange={() =>
                      selectedJanCodes.size >= processedRows.length
                        ? setSelectedJanCodes(new Set())
                        : setSelectedJanCodes(new Set(processedRows.map((r) => r.jan_code)))
                    }
                    className="rounded border-slate-300 text-primary"
                  />
                  全選択
                </label>
                <button type="button" onClick={executeDelete} disabled={selectedJanCodes.size === 0 || saving} className={`${buttonClass} bg-white text-slate-700 border border-slate-200 disabled:opacity-50`}>
                  削除
                </button>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-3">
                <div className="relative rounded-lg border border-slate-200 bg-white shadow-sm max-w-xs">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input type="text" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} placeholder="検索..." className={`${inputClass} pl-10 border-0 focus-visible:ring-0 rounded-lg`} />
                </div>
                <input type="file" accept=".csv" ref={csvInputRef} className="hidden" onChange={handleCsvImport} />
                <button type="button" onClick={() => csvInputRef.current?.click()} disabled={saving} className={`${buttonClass} bg-white text-slate-700 border border-slate-200 disabled:opacity-50`}>
                  <Upload className="mr-2 h-4 w-4" />
                  CSV取込
                </button>
                <button type="button" onClick={handleCsvExport} className={`${buttonClass} bg-white text-slate-700 border border-slate-200`}>
                  <Download className="mr-2 h-4 w-4" />
                  CSV出力
                </button>
              </div>
            </div>
          )}

          <div className="p-6">
            {loading && <p className="text-sm text-slate-500 py-8 text-center">読み込み中...</p>}
            {!loading && rows.length === 0 && <p className="text-sm text-slate-400 py-8 text-center">商品を登録してください</p>}
            {!loading && rows.length > 0 && (
              <div className="relative w-full max-h-[calc(100vh-280px)] overflow-y-auto border border-slate-200 rounded-md">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left min-w-[600px]">
                    <thead className="sticky top-0 z-10 bg-white border-b border-slate-200 text-xs uppercase text-slate-500 font-semibold shadow-sm">
                    <tr>
                      <th className="px-6 py-4 w-10"></th>
                      <th className="px-6 py-4">
                        {SortBtn({ k: "jan_code", children: "JANコード" })}
                      </th>
                      <th className="px-6 py-4">
                        {SortBtn({ k: "brand", children: "ブランド" })}
                      </th>
                      <th className="px-6 py-4">
                        {SortBtn({ k: "product_name", children: "商品名" })}
                      </th>
                      <th className="px-6 py-4">
                        {SortBtn({ k: "model_number", children: "型番" })}
                      </th>
                      <th className="px-6 py-4 w-36 whitespace-nowrap">
                        <div className="flex justify-end">
                          {SortBtn({ k: "current_stock", children: "現在庫数" })}
                        </div>
                      </th>
                      {["新品", "中古"].map((condition) => (
                        <th key={condition} className="px-3 py-4 text-right">
                          <span className="whitespace-nowrap">販売中の平均</span><br /><span className="whitespace-nowrap">（{condition}）</span>
                          {condition === "新品" && costs && <div className="text-xs font-normal normal-case">計算時刻 {new Date(costs.calculated_at).toLocaleString("ja-JP")}</div>}
                        </th>
                      ))}
                      {['新品', '中古'].map(condition => <th key={condition} className="px-3 py-4 text-right whitespace-nowrap">売れる数<br />（{condition}）</th>)}
                      <th className="px-6 py-4 w-24 text-center">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {processedRows.map((row) => (
                      <tr key={row.jan_code} className="hover:bg-slate-50/50">
                        <td className="px-6 py-4">
                          <input
                            type="checkbox"
                            checked={selectedJanCodes.has(row.jan_code)}
                            onChange={() =>
                              setSelectedJanCodes((p) => {
                                const n = new Set(p);
                                if (n.has(row.jan_code)) n.delete(row.jan_code);
                                else n.add(row.jan_code);
                                return n;
                              })
                            }
                            className="rounded border-slate-300 text-primary"
                          />
                        </td>
                        <td className="px-6 py-4">{row.jan_code}</td>
                        <td className="px-6 py-4">
                          {editingJanCode === row.jan_code && editDraft ? (
                            <input value={editDraft.brand ?? ""} onChange={(e) => setEditDraft({ ...editDraft, brand: e.target.value || null })} className={`${inputClass} h-9`} />
                          ) : (
                            row.brand ?? "—"
                          )}
                        </td>
                        <td className="px-6 py-4">
                          {editingJanCode === row.jan_code && editDraft ? (
                            <input value={editDraft.product_name} onChange={(e) => setEditDraft({ ...editDraft, product_name: e.target.value })} className={`${inputClass} h-9`} />
                          ) : (
                            row.product_name
                          )}
                        </td>
                        <td className="px-6 py-4">
                          {editingJanCode === row.jan_code && editDraft ? (
                            <input value={editDraft.model_number ?? ""} onChange={(e) => setEditDraft({ ...editDraft, model_number: e.target.value || null })} className={`${inputClass} h-9`} />
                          ) : (
                            row.model_number ?? "—"
                          )}
                        </td>
                        <td className="px-6 py-4 text-right tabular-nums whitespace-nowrap text-slate-800">
                          <span className="inline-block min-w-[4.5rem] text-right">{row.current_stock} 個</span>
                        </td>
                        <td className="px-3 py-4 text-right">{costCell(row.jan_code, "new")}</td>
                        <td className="px-3 py-4 text-right">{costCell(row.jan_code, "used")}</td>
                        <td className="px-3 py-4 text-right">{sellableCell(row.jan_code, "new")}</td>
                        <td className="px-3 py-4 text-right">{sellableCell(row.jan_code, "used")}</td>
                        <td className="px-6 py-4 text-center">
                          <button type="button" onClick={() => void openGroup(row.jan_code)} className={`${buttonClass} h-9 px-2 bg-white border border-slate-200`}>JAN のまとまり</button>
                          {editingJanCode === row.jan_code ? (
                            <div className="flex justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => void saveEdit()}
                                disabled={saving}
                                className={`${buttonClass} h-9 px-2 bg-primary text-white disabled:opacity-50`}
                              >
                                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                              </button>
                              <button type="button" onClick={() => { setEditingJanCode(null); setEditDraft(null); }} className={`${buttonClass} h-9 px-2 bg-white border border-slate-200`}>
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingJanCode(row.jan_code);
                                setEditDraft({ ...row });
                              }}
                              disabled={saving}
                              className={`${buttonClass} h-9 px-2 bg-white border border-slate-200 disabled:opacity-50`}
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
      {groupJan && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="JAN のまとまり">
        <div className="w-full max-w-xl rounded-lg bg-white p-6 shadow-xl">
          <div className="flex justify-between"><h2 className="text-lg font-semibold">JAN のまとまり</h2><button type="button" onClick={() => setGroupJan(null)}>閉じる</button></div>
          {groupError && <p role="alert" className="my-2 text-red-700">{groupError}</p>}
          {!groupBusy && !group && <p className="my-3">この JAN だけ</p>}
          {group && <ul className="my-3 space-y-2">{members.map(m => <li key={m.jan} className="flex items-center justify-between gap-2"><span>{m.jan}　{m.product_name || "商品マスタにない JAN です"}　{m.model_number || "—"}</span><button type="button" disabled={groupBusy} onClick={() => void changeGroup(m.jan)} className={`${buttonClass} h-9 px-2 border`}>外す</button></li>)}</ul>}
          <label className="block">JAN を追加<input value={addJan} onChange={e => setAddJan(e.target.value.trim())} className={inputClass} /></label>
          {candidateKnown && <p className="my-2">{candidate ? `${candidate.product_name}　${candidate.model_number || "—"}` : "商品マスタにない JAN です"}</p>}
          <button type="button" disabled={groupBusy || !/^[0-9]{13}$/.test(addJan)} onClick={() => void changeGroup()} className={`${buttonClass} mt-3 bg-primary text-white`}>追加</button>
        </div>
      </div>}
    </div>
  );
}
