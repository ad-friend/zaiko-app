// @ts-ignore Node の型除去試験でも同じ実装を読み込む。
import { getJanGroup } from "./jan-groups.ts";
// @ts-ignore Node の型除去試験でも同じ実装を読み込む。
import { normalizeStockCondition } from "./amazon-condition-match.ts";
// @ts-ignore Node の型除去試験でも同じ実装を読み込む。
import { INBOUND_FILTER_SALABLE_FOR_ALLOCATION } from "./inbound-stock-status.ts";

type Stock = { id: number; condition_type: string | null; created_at: string | null; order_id: string | null };
export async function findSingleStock(db: any, jan: string, orderId: string, condition: string | null): Promise<{ available: Stock[]; matching: Stock[] }> {
  const { jans } = await getJanGroup(db, jan);
  const query = db.from("inbound_items").select("id, condition_type, created_at, order_id");
  const { data, error } = await (jans.length >= 2 ? query.in("jan_code", jans) : query.eq("jan_code", jan))
    .is("settled_at", null).is("parent_item_id", null).or(INBOUND_FILTER_SALABLE_FOR_ALLOCATION);
  if (error) throw error;
  const available: Stock[] = (data ?? []).filter((row: Stock) => !String(row.order_id ?? "").trim() || String(row.order_id).trim() === String(orderId).trim());
  const matching = available.filter(row => normalizeStockCondition(row.condition_type) === condition).sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0;
    const tb = b.created_at ? Date.parse(b.created_at) : 0;
    if (ta !== tb) return ta - tb;
    const na = Number(a.id), nb = Number(b.id);
    return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a.id ?? "").localeCompare(String(b.id ?? ""));
  });
  return { available, matching };
}

export function canAutoAllocateSingle(condition: string | null, quantity: number, matchingCount: number): boolean {
  return condition === "new" ? matchingCount >= quantity : matchingCount === 1 && quantity === 1;
}
