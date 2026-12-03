"use client";
import { useEffect, useState } from "react";

// 新しい注文の窓口と今の取り込みの照合（毎朝の結果を見るだけ。ボタンなし）
type Diff = { order_id: string; reasons: string[] };
type Result = { complete: boolean; reason?: string; counts?: Record<string, number>; differences?: Diff[] };
type Data = { date: string; result: Result | null } | { error: string } | null;

export default function OrderMirrorComparePanel() {
  const [data, setData] = useState<Data>(null);
  useEffect(() => {
    fetch("/api/orders-mirror-compare", { cache: "no-store" })
      .then((r) => r.json())
      .then(setData)
      .catch(() => setData({ error: "取得できませんでした" }));
  }, []);
  const body = (() => {
    if (data && "error" in data) return <p>{data.error}</p>;
    const r = data?.result;
    if (!data || !r) return <p>保存された結果はありません</p>;
    if (!r.complete) return <p>{data.date}：未完了（{r.reason}）</p>;
    const diffs = r.differences ?? [];
    return (
      <>
        <p>{data.date}：{Object.entries(r.counts ?? {}).map(([k, v]) => `${k} ${v}`).join("・")}</p>
        {diffs.length > 0 && (
          <table className="mt-2 text-xs">
            <thead><tr><th className="pr-4 text-left">注文番号</th><th className="text-left">区分</th></tr></thead>
            <tbody>{diffs.map((d) => <tr key={d.order_id}><td className="pr-4">{d.order_id}</td><td>{d.reasons.join("・")}</td></tr>)}</tbody>
          </table>
        )}
      </>
    );
  })();
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
      <h2 className="mb-1 font-semibold text-slate-800">新しい注文の窓口との照合（試験中・見るだけ）</h2>
      {body}
    </section>
  );
}
