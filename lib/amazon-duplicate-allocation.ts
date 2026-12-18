import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeOrderCondition, normalizeStockCondition } from './amazon-condition-match';
import { INBOUND_FILTER_SALABLE_FOR_ALLOCATION } from './inbound-stock-status';
import { fetchDescendantIds } from './inventory-assembly';

type Line = { sku: string | null; quantity: number | null; reconciliation_status: string | null; jan_code: string | null; condition_id: string | null };
export async function allocateDuplicateOrder(client: SupabaseClient, oid: string, lines: Line[]): Promise<{ok: boolean; reason: string}> {
  const active = lines.filter(l => !['canceled','cancelled','returned'].includes(String(l.reconciliation_status ?? '').trim().toLowerCase()));
  const skus = new Set(active.map(l => String(l.sku ?? '').trim()));
  const janSet = new Set(active.map(l => String(l.jan_code ?? '').trim()));
  const conds = new Set(active.map(l => normalizeOrderCondition(l.condition_id)));
  if (skus.size !== 1 || skus.has('') || janSet.size !== 1 || janSet.has('') || conds.size !== 1 || !conds.has('new') || active.some(l => !Number.isInteger(Number(l.quantity)) || Number(l.quantity) < 1)) return {ok:false,reason:'注文のSKU・JAN・区分・数量を安全に判定できません'};
  const sku = [...skus][0], jan = [...janSet][0];
  const {data: maps, error: me} = await client.from('sku_mappings').select('sku, jan_code, quantity').eq('platform','Amazon').eq('sku',sku);
  if (me) throw me;
  if ((maps ?? []).length > 1 || (maps ?? []).some(m => Number(m.quantity || 1) !== 1 || String(m.jan_code ?? '').trim() !== jan)) return {ok:false,reason:'セットまたはJANが一致しない商品です'};
  const needed = active.reduce((n,l) => n + Number(l.quantity),0);
  const countRoots = async () => { const {count,error} = await client.from('inbound_items').select('id',{count:'exact',head:true}).eq('order_id',oid).is('parent_item_id',null); if(error) throw error; return count ?? 0; };
  const {data: existing, error: existingError} = await client.from('inbound_items').select('id, jan_code, condition_type').eq('order_id',oid).is('parent_item_id',null);
  if (existingError) throw existingError;
  if ((existing ?? []).some(r => String(r.jan_code ?? '').trim() !== jan || normalizeStockCondition(r.condition_type) !== 'new')) return {ok:false,reason:'付いている在庫の JAN か区分が注文と違うため、手動確認に回しました'};
  const linked = (existing ?? []).length;
  if (linked > needed) return {ok:false,reason:`注文の親在庫数 ${linked} が必要数 ${needed} を超えています`};
  const missing = needed-linked;
  if (missing) {
    const {data, error} = await client.from('inbound_items').select('id, condition_type, created_at').eq('jan_code',jan).is('settled_at',null).is('parent_item_id',null).is('order_id',null).or(INBOUND_FILTER_SALABLE_FOR_ALLOCATION);
    if(error) throw error;
    const candidates = (data ?? []).filter(r => normalizeStockCondition(r.condition_type) === 'new').sort((a,b) => (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0) || Number(a.id)-Number(b.id));
    if(candidates.length < missing) return {ok:false,reason:'引当可能な在庫が不足しています'};
    const roots = candidates.slice(0,missing).map(r => Number(r.id));
    const result = await claimFreeRootsAndDescendants(client, oid, roots);
    if (!result.ok) return result;
  }
  const finalCount = await countRoots();
  if(finalCount !== needed) return {ok:false,reason:`取得後の親在庫数 ${finalCount} が必要数 ${needed} と一致しません。今回取得分は保持しました`};
  return {ok:true,reason:''};
}

/** order_id が空の行だけを付け、返った ID が予定と違えば今回付けた ID だけを戻す */
export async function claimFreeRootsAndDescendants(client: SupabaseClient, oid: string, roots: number[]): Promise<{ok: boolean; reason: string}> {
  const claimed: number[] = [];
  const rollback = async () => {
    if (!claimed.length) return;
    const {error} = await client.from('inbound_items').update({order_id:null}).in('id',claimed).eq('order_id',oid);
    if (error) throw new Error(`在庫を付ける更新に失敗: ${error.message}`);
  };
  const claim = async (ids: number[]) => {
    if (!ids.length) return true;
    const {data,error} = await client.from('inbound_items').update({order_id:oid}).in('id',ids).is('order_id',null).select('id');
    if (error) throw error;
    const got = (data ?? []).map(r => Number(r.id));
    claimed.push(...got);
    return got.length === ids.length && new Set(got).size === ids.length && ids.every(id => got.includes(id));
  };
  try {
    if (!await claim(roots)) { await rollback(); return {ok:false,reason:'在庫を付けている途中でほかの処理と重なったため、今回の分を戻して手動確認に回しました'}; }
    const descendants = await fetchDescendantIds(roots,client);
    if (!await claim(descendants)) { await rollback(); return {ok:false,reason:'セット・部品の在庫を付けている途中でほかの処理と重なったため、今回の分を戻して手動確認に回しました'}; }
  } catch(e) { await rollback(); throw e; }
  return {ok:true,reason:''};
}
