export type Condition = "new" | "used";
export type Stock = { jan_code: string; condition: Condition; selling: number; inspecting: number };
export type OrderLine = { order_id: string; jan_code: string; condition: Condition; required: number; linked: number; needs_review?: boolean };
export type SkuMapping = { sku: string; jan_code: string; quantity: number };
export type Mapping = { asin: string; condition: Condition; jan_code: string; source: "manual" | "catalog" };
export type FbaFields = { sellable: number; inbound_working: number; inbound_shipped: number; inbound_receiving: number; reserved_other: number; reserved_customer_order: number; unfulfillable: number; researching: number; total: number };
type FbaItem = { jan_code: string; condition: Condition | null; state: string; reason: string | null } & { [K in keyof FbaFields]: number | null };
type FbaResponse = { version: number; status: string; fetched_at: string | null; items: FbaItem[]; unmatched: { sku: string; asin: string | null; quantity: number | null; reason: string; jan_code?: string | null }[]; not_listed: { sku: string; asin: string | null; quantity: number | null; reserved_customer_order: number | null }[]; mappings: Mapping[] };
export type Status = "取得できず" | "古い" | "数なし" | "FBAの方が多い" | "足りない" | "参考" | "計算できた";
const fields: (keyof FbaFields)[] = ["sellable", "inbound_working", "inbound_shipped", "inbound_receiving", "reserved_other", "reserved_customer_order", "unfulfillable", "researching", "total"];
const key = (...values: string[]) => JSON.stringify(values);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const validTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** SKU マスタのセットを優先し、なければ ASIN と区分で手入力、カタログの順に結ぶ。 */
export function resolveOrderJan(sku: string, asin: string | null, condition: Condition, skuMaster: SkuMapping[], mappings: Mapping[]): { jan_code: string; quantity: number }[] {
  const parts = skuMaster.filter(x => x.sku === sku && x.jan_code && count(x.quantity) && x.quantity > 0);
  if (parts.length) return parts.map(({ jan_code, quantity }) => ({ jan_code, quantity }));
  const match = (source: Mapping["source"]) => mappings.find(x => x.asin === asin && x.condition === condition && x.source === source && x.jan_code);
  const mapping = match("manual") ?? match("catalog");
  return mapping ? [{ jan_code: mapping.jan_code, quantity: 1 }] : [];
}

function parseFba(value: unknown): FbaResponse | null {
  if (!isRecord(value) || value.version !== 1 || value.status !== "ok" || !validTime(value.fetched_at) || !Array.isArray(value.items) || !Array.isArray(value.unmatched) || !Array.isArray(value.not_listed) || !Array.isArray(value.mappings)) return null;
  if (!value.items.every((x: unknown) => isRecord(x) && typeof x.jan_code === "string" && x.jan_code.length > 0 && (x.condition === "new" || x.condition === "used" || x.condition === null) && (x.state === "ok" || x.state === "数なし") && (x.reason === null || typeof x.reason === "string") && fields.every(f => x.state === "ok" ? count(x[f]) : x[f] === null))) return null;
  if (!value.mappings.every((x: unknown) => isRecord(x) && typeof x.asin === "string" && typeof x.jan_code === "string" && (x.condition === "new" || x.condition === "used") && (x.source === "manual" || x.source === "catalog"))) return null;
  if (!value.unmatched.every((x: unknown) => isRecord(x) && typeof x.sku === "string" && (x.asin === null || typeof x.asin === "string") && (x.quantity === null || count(x.quantity)) && typeof x.reason === "string")) return null;
  if (!value.not_listed.every((x: unknown) => isRecord(x) && typeof x.sku === "string" && (x.asin === null || typeof x.asin === "string") && (x.quantity === null || count(x.quantity)) && (x.reserved_customer_order === null || count(x.reserved_customer_order)))) return null;
  const keys = value.items.map((x: FbaItem) => key(x.jan_code, String(x.condition)));
  if (new Set(keys).size !== keys.length) return null;
  return value as FbaResponse;
}

export function calculateSellableStock(input: { stocks: Stock[]; orders: OrderLine[]; fba: unknown; mirror: { success_at: string | null; has_w: boolean }; now: string; sku_master?: SkuMapping[] }) {
  const fba = parseFba(input.fba);
  const now = Date.parse(input.now);
  const failed = !fba || !Number.isFinite(now) || !input.mirror.has_w || !validTime(input.mirror.success_at);
  const stale = Boolean((fba && Number.isFinite(now) && now - Date.parse(fba.fetched_at!) > 25 * 3600000) || (validTime(input.mirror.success_at) && Number.isFinite(now) && now - Date.parse(input.mirror.success_at) > 30 * 60000));
  const groups = new Map<string, { jan: string; condition: Condition; required: number; linked: number; review: boolean }>();
  for (const o of input.orders) {
    const k = key(o.order_id, o.jan_code, o.condition), g = groups.get(k) ?? { jan: o.jan_code, condition: o.condition, required: 0, linked: 0, review: false };
    g.required += o.required; g.linked = Math.max(g.linked, o.linked); g.review ||= Boolean(o.needs_review); groups.set(k, g);
  }
  const keys = new Map<string, Stock>();
  for (const s of input.stocks) keys.set(key(s.jan_code, s.condition), s);
  for (const o of input.orders) if (!keys.has(key(o.jan_code, o.condition))) keys.set(key(o.jan_code, o.condition), { jan_code: o.jan_code, condition: o.condition, selling: 0, inspecting: 0 });
  for (const item of fba?.items ?? []) for (const c of item.condition ? [item.condition] : ["new", "used"] as Condition[]) if (!keys.has(key(item.jan_code, c))) keys.set(key(item.jan_code, c), { jan_code: item.jan_code, condition: c, selling: 0, inspecting: 0 });
  const unresolved = fba?.unmatched.length ?? 0;
  const rows = [...keys.values()].map(s => {
    const item = fba?.items.find(x => x.jan_code === s.jan_code && x.condition === s.condition);
    const related = [...groups.values()].filter(x => x.jan === s.jan_code && x.condition === s.condition);
    const waiting = related.reduce((sum, x) => sum + Math.max(0, x.required - x.linked), 0);
    const review_count = related.filter(x => x.review).length;
    const opposite = fba?.items.some(x => x.jan_code === s.jan_code && (x.condition === null || (x.condition !== s.condition && !item && s.selling + s.inspecting > 0)));
    const absent = fba?.not_listed.some(x => (x.quantity ?? 0) > 0 && resolveOrderJan(x.sku, x.asin, s.condition, input.sku_master ?? [], fba.mappings).some(p => p.jan_code === s.jan_code));
    const candidate = fba?.unmatched.some(x => x.jan_code === s.jan_code);
    const reason = item?.state === "数なし" ? item.reason ?? "FBA の数を確定できない" : absent ? "出品にない FBA 在庫" : candidate ? "FBA対応未確認" : opposite ? "区分が違う" : null;
    const breakdown = item?.state === "ok" ? Object.fromEntries(fields.map(f => [f, item[f]])) as FbaFields : item ? null : Object.fromEntries(fields.map(f => [f, 0])) as FbaFields;
    const fbaTotal = breakdown ? fields.filter(f => f !== "reserved_customer_order" && f !== "total").reduce((n, f) => n + breakdown[f], 0) : null;
    const states: Status[] = [];
    if (failed) states.push("取得できず");
    if (stale) states.push("古い");
    if (reason) states.push("数なし");
    if (fbaTotal !== null && fbaTotal > s.selling + s.inspecting) states.push("FBAの方が多い");
    if (fbaTotal !== null && s.selling - waiting - fbaTotal < 0) states.push("足りない");
    if (unresolved) states.push("参考");
    if (!states.length) states.push("計算できた");
    const status = states[0];
    return { jan_code: s.jan_code, condition: s.condition, sellable: status === "取得できず" || status === "古い" || status === "数なし" ? null : Math.max(0, s.selling - waiting - (fbaTotal ?? 0)), status, states, reason: status === "取得できず" ? "FBA または注文の写しを取得できない" : status === "古い" ? "FBA または注文の写しが古い" : reason, exclusion: { quantity: 0, note: null, at: null }, needs_review: review_count > 0, review_count, fba_fetched_at: fba?.fetched_at ?? null, breakdown: { selling: s.selling, inspecting: s.inspecting, waiting, fba: breakdown, fba_total: fbaTotal } };
  });
  return { calculated_at: input.now, mirror_success_at: input.mirror.success_at, mirror_has_w: input.mirror.has_w, fba_fetched_at: fba?.fetched_at ?? null, error_reason: failed ? "FBA または注文の写しを取得できない" : stale ? "FBA または注文の写しが古い" : null, reference: unresolved > 0, unmatched_count: unresolved, unmatched: fba?.unmatched ?? [], not_listed: fba?.not_listed ?? [], rows };
}
