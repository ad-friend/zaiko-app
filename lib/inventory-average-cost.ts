import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { normalizeStockCondition } from "./amazon-condition-match";

export type CostRow = {
  id: number; parent_item_id: number | null; jan_code: string | null;
  condition_type: string | null; effective_unit_price: number | string | null;
  order_id: string | null; settled_at: string | null; exit_type: string | null;
  stock_status: string | null; item_kind: string | null;
};
export type CostResult = { jan_code: string; condition: "new" | "used"; count: number; average: number | null; status: string; unknown_count: number; one_yen_count: number };

export function calculateAverageCosts(roots: CostRow[], descendants: CostRow[]) {
  const children = new Map<number, CostRow[]>();
  for (const row of [...roots, ...descendants]) {
    if (row.parent_item_id != null) children.set(row.parent_item_id, [...(children.get(row.parent_item_id) ?? []), row]);
  }
  const seen = new Set<number>();
  function cost(root: CostRow): number | null {
    let total = 0, unknown = false;
    const stack = [root];
    while (stack.length) {
      const row = stack.pop()!;
      if (seen.has(row.id)) throw new Error("Invalid assembly cycle or duplicate");
      seen.add(row.id);
      const price = row.effective_unit_price == null || String(row.effective_unit_price).trim() === "" ? NaN : Number(row.effective_unit_price);
      if (!Number.isFinite(price) || price <= 0) unknown = true;
      else total += price;
      stack.push(...(children.get(row.id) ?? []));
    }
    return unknown ? null : total;
  }
  const groups = new Map<string, CostResult & { sum: number }>();
  let unknown_condition_count = 0;
  for (const row of roots) {
    if (row.parent_item_id != null || String(row.item_kind ?? "").trim().toLowerCase() === "part" || row.settled_at || row.exit_type || String(row.order_id ?? "").trim()) continue;
    const stock = String(row.stock_status ?? "").trim().toLowerCase();
    if (stock && stock !== "available") continue;
    const jan = String(row.jan_code ?? "").trim();
    if (!jan) continue;
    const condition = normalizeStockCondition(row.condition_type);
    if (!condition) { unknown_condition_count++; continue; }
    const key = JSON.stringify([jan, condition]);
    const group = groups.get(key) ?? { jan_code: jan, condition, count: 0, average: null, status: "確定", unknown_count: 0, one_yen_count: 0, sum: 0 };
    group.count++;
    const value = cost(row);
    if (value == null) group.unknown_count++;
    else { group.sum += value; if (value <= 1) group.one_yen_count++; }
    groups.set(key, group);
  }
  const costs: CostResult[] = [...groups.values()].map(({ sum, ...group }) => {
    const known = group.count - group.unknown_count;
    return { ...group, average: known ? sum / known : null, status: !known ? "原価不明" : group.unknown_count ? "一部不明" : group.one_yen_count === known ? "1円のみ" : group.one_yen_count ? "1円あり" : "確定" };
  });
  return { costs, unknown_condition_count };
}

const columns = "id,jan_code,condition_type,effective_unit_price,order_id,settled_at,exit_type,stock_status,parent_item_id,item_kind";

export async function readInventoryCostRows(client: SupabaseClient) {
  async function pages(parts: boolean) {
    const rows: CostRow[] = [];
    let lastId = 0;
    for (;;) {
      let query = client.from("inbound_items").select(columns).order("id", { ascending: true }).limit(1000).gt("id", lastId);
      query = parts ? query.not("parent_item_id", "is", null) : query.is("settled_at", null).is("exit_type", null).is("parent_item_id", null);
      const { data, error } = await query;
      if (error) throw error;
      if (!data?.length) break;
      const page = data as CostRow[];
      if (page[page.length - 1].id <= lastId) throw new Error("Invalid page order");
      rows.push(...page);
      lastId = page[page.length - 1].id;
    }
    return rows;
  }
  const roots = await pages(false);
  const descendants = await pages(true);
  return { roots, descendants };
}

export async function readCosts(client: SupabaseClient) {
  const { roots, descendants } = await readInventoryCostRows(client);
  return { ...calculateAverageCosts(roots, descendants), calculated_at: new Date().toISOString() };
}

export async function costsResponse(client: SupabaseClient) {
  try { return NextResponse.json(await readCosts(client)); }
  catch { return NextResponse.json({ error: "平均原価を取得できませんでした" }, { status: 500 }); }
}
