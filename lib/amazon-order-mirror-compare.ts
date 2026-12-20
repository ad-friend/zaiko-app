// @ts-ignore Node type stripping
import { makeReflectionRows } from "./amazon-order-reflection.ts";
// @ts-ignore Node type stripping.
import { normalizeOrderCondition, normalizeStockCondition } from "./amazon-condition-match.ts";

// 注文番号と SKU を単位に比較する。
type Row = Record<string, string | number | null | undefined>;
export function compareOrderMirror(input: { heads: Row[]; items: Row[]; orders: Row[]; stock: Row[]; mappings: Row[]; t0: string; now: string; pendingReleased?: number; freshness?: Row; janOf?: (sku: string, asin: string | null) => string | null; janGroupMap?: Map<string, string> }) {
  const { heads, items, orders, stock, mappings, t0, now } = input;
  const start = Date.parse(t0), current = Date.parse(now);
  if (!Number.isFinite(start) || !Number.isFinite(current)) throw new Error("日時が不正です");
  const hs = heads.filter(h => Date.parse(String(h.ordered_at ?? '')) >= start || Date.parse(String(h.amazon_updated_at ?? '')) >= start);
  const ids = new Set([...hs.map(h => h.order_id), ...orders.filter(o => Date.parse(String(o.created_at ?? '')) >= start).map(o => o.amazon_order_id)]);
  const counts: Record<string, number> = { 一致: 0, 保留中: 0, 待ち: 0, 新しい窓口だけ: 0, 今の窓口だけ: 0, 数量の違い: 0, 新品中古の違い: 0, 不明: 0, キャンセルの違い: 0, 対象外: 0, 同じ時刻で中身が違う: 0, 保留の解除: input.pendingReleased ?? 0, キャンセル: 0, 一部キャンセル: 0, 在庫不足: 0, 在庫判定できず: 0, 返品済み: 0 };
  const reflectionDifferences: Array<{ order_id: string | number | null | undefined; flags: string[]; expected: unknown[]; current: unknown[] }> = [];
  const differences: Array<{ order_id: string | number | null | undefined; reasons: string[]; status: string | number | null; current_status: Array<string | number | null | undefined>; items: unknown[] }> = [];
  const condition = (s: string | number | null | undefined, kind: 'order' | 'stock' | 'mirror' = 'mirror') => {
    const value = typeof s === 'string' ? s : null;
    if (kind === 'mirror') return value === '新品' || value === '中古' ? value : '不明';
    const normalized = kind === 'order' ? normalizeOrderCondition(value) : normalizeStockCondition(value);
    return normalized === 'new' ? '新品' : normalized === 'used' ? '中古' : '不明';
  };
  for (const id of ids) {
    const h = hs.find(x => x.order_id === id), old = orders.filter(x => x.amazon_order_id === id), lines = items.filter(x => x.order_id === id);
    const reasons = new Set<string>();
    const add = (k: string) => { reasons.add(k); counts[k] = (counts[k] ?? 0) + 1; };
    const active = old.filter(x => !['canceled', 'returned'].includes(String(x.reconciliation_status)));
    const bySku = (rows: Row[], condKey: string) => {
      const map = new Map<string, { quantity: number; conditions: string[]; sources: string[] }>();
      for (const row of rows) {
        const sku = String(row.sku ?? '');
        const value = map.get(sku) ?? { quantity: 0, conditions: [], sources: [] };
        value.quantity += Number(row.quantity ?? 0);
        value.conditions.push(condition(row[condKey], condKey === 'condition_id' ? 'order' : 'mirror'));
        if (row.condition_source) value.sources.push(String(row.condition_source));
        map.set(sku, value);
      }
      return map;
    };
    // 返品済みの行は、その数量だけ写しから引いて比べる（同じ SKU に返品と未返品が混ざっても残りを比べる）
    const returnedQty = new Map<string, number>();
    for (const x of old.filter(x => x.reconciliation_status === 'returned')) returnedQty.set(String(x.sku ?? ''), (returnedQty.get(String(x.sku ?? '')) ?? 0) + Number(x.quantity ?? 0));
    if (returnedQty.size) counts['返品済み']++;
    const a = bySku(lines, 'condition_type');
    const b = bySku(active, 'condition_id');
    const mirrorQty = (s: string) => Math.max(0, (a.get(s)?.quantity ?? 0) - (returnedQty.get(s) ?? 0));
    const skus = [...new Set([...a.keys(), ...b.keys()])];
    const detail = skus.map(sku => ({ sku, mirror: a.get(sku) ?? null, current: b.get(sku) ?? null }));
    if (h?.reflection_reason === '同じ時刻で中身が違う') counts['同じ時刻で中身が違う']++;
    if (h?.order_status === 'CANCELLED') counts['キャンセル']++;
    if (lines.some(x => condition(x.condition_type) === '不明')) counts['不明']++;
    const waiting = h && current - Date.parse(String(h.amazon_updated_at ?? '')) <= 195 * 60000;
    if (h && (h.order_status === 'UNFULFILLABLE' || h.fulfillment_channel === 'NON_AMAZON')) counts['対象外']++;
    else if (h && ['PENDING', 'PENDING_AVAILABILITY'].includes(String(h.order_status))) { counts['保留中']++; if (old.length) add('保留なのに今の窓口にある'); }
    else if (!h) add('今の窓口だけ');
    else if (!old.length) { if (waiting) counts['待ち']++; else add('新しい窓口だけ'); }
    else {
      const cancelled = h.order_status === 'CANCELLED';
      // キャンセルの行があり、残りが全部キャンセルか返品済み（返品だけの注文はキャンセルとみなさない）
      const oldCancelled = old.some(x => x.reconciliation_status === 'canceled') && old.every(x => ['canceled', 'returned'].includes(String(x.reconciliation_status)));
      if (cancelled !== oldCancelled && !waiting) add('キャンセルの違い');
      if (!cancelled && !oldCancelled) {
        if (skus.some(s => mirrorQty(s) !== (b.get(s)?.quantity ?? 0))) { add('数量の違い'); if (skus.some(s => mirrorQty(s) < (b.get(s)?.quantity ?? 0))) counts['一部キャンセル']++; }
        if (skus.some(s => { const x = a.get(s), y = b.get(s); return x && y && x.conditions.some(c => c !== '不明' && y.conditions.some(d => d !== '不明' && c !== d)); })) add('新品中古の違い');
      }
      if (!reasons.size) counts['一致']++;
    }
    const janKey = (jan: unknown) => input.janGroupMap?.has(String(jan)) ? `group:${input.janGroupMap.get(String(jan))}` : `jan:${String(jan)}`;
    const needs = new Map<string, number>(); let unknown = false;
    for (const row of old.filter(x => ['reconciled', 'completed'].includes(String(x.reconciliation_status)))) {
      const map = mappings.filter(m => m.sku === row.sku); const set = map.length > 1 || (map.length === 1 && Number(map[0].quantity || 1) > 1);
      const components = set ? map : [{ jan_code: row.jan_code || map[0]?.jan_code, quantity: 1 }];
      const c = condition(row.condition_id, 'order'); if (c === '不明') unknown = true;
      for (const m of components) { if (!m.jan_code) { unknown = true; continue; } const key = `${janKey(m.jan_code)}\u0000${c}`; needs.set(key, (needs.get(key) ?? 0) + Number(m.quantity || 1) * Number(row.quantity ?? 0)); }
    }
    if (unknown) counts['在庫判定できず']++;
    if ([...needs].some(([key, n]) => stock.filter(x => x.order_id === id && !x.parent_item_id && `${janKey(x.jan_code)}\u0000${condition(x.condition_type, 'stock')}` === key).length < n)) { counts['在庫不足']++; reasons.add('在庫不足'); }
    if (h) {
      const status = String(h.reflection_status ?? "");
      if (status) counts[`反映：${status}`] = (counts[`反映：${status}`] ?? 0) + 1;
      const channel = String(h.sales_channel ?? "（空）"); counts[`経路：${channel}`] = (counts[`経路：${channel}`] ?? 0) + 1;
      if (old.length && input.janOf && ["UNSHIPPED", "PARTIALLY_SHIPPED", "SHIPPED"].includes(String(h.order_status)) && old.every(x => !["canceled", "returned"].includes(String(x.reconciliation_status)))) {
        const expected = makeReflectionRows(h, lines, input.janOf);
        const allSkus = new Set([...expected.map(x => String(x.sku)), ...old.map(x => String(x.sku))]);
        const flags = new Set<string>();
        for (const sku of allSkus) {
          const a = expected.filter(x => String(x.sku) === sku), b = old.filter(x => String(x.sku) === sku);
          if (a.length !== b.length) flags.add("行数");
          if (a.reduce((n,x) => n + Number(x.quantity), 0) !== b.reduce((n,x) => n + Number(x.quantity), 0)) flags.add("数量");
          if (a.map(x => condition(x.condition_id, "order")).sort().join("|") !== b.map(x => condition(x.condition_id, "order")).sort().join("|")) flags.add("新品中古");
          if (a.map(x => x.jan_code ?? "").sort().join("|") !== b.map(x => x.jan_code ?? "").sort().join("|")) flags.add("JAN");
        }
        // 今の「違い」の一覧・数は変えない。反映の行の違いは別の一覧と数で持つ
        for (const flag of flags) counts[`反映の行の違い：${flag}`] = (counts[`反映の行の違い：${flag}`] ?? 0) + 1;
        if (flags.size) reflectionDifferences.push({ order_id: id, flags: [...flags], expected, current: old });
      }
    }
    if (reasons.size) differences.push({ order_id: id, reasons: [...reasons], status: h?.order_status ?? null, current_status: old.map(x => x.reconciliation_status), items: detail });
  }
  return { complete: true as const, t0, asOf: now, counts, differences, reflectionDifferences, freshness: input.freshness ?? null };
}

