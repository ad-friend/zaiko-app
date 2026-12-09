import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { safeEqual } from "./app-auth";
import { readCosts } from "./inventory-average-cost";

const paths = new Set(["/api/readonly/costs", "/api/readonly/orders-compare", "/api/readonly/sellable-stock", "/api/readonly/amazon-sales"]);
export async function isReadonlyApiRequest(pathname: string, method: string, authorization: string | null): Promise<boolean> {
  const key = process.env.READONLY_API_KEY;
  if (!paths.has(pathname) || method !== "GET" || !key || !authorization?.startsWith("Bearer ")) return false;
  const given = authorization.slice(7);
  return !!given && await safeEqual(given, key);
}

type Mapping = { id: number; sku: string; jan_code: string; quantity: number };
export async function readAmazonMappings(client: SupabaseClient) {
  const mappings: Omit<Mapping, "id">[] = [];
  let lastId = 0;
  for (;;) {
    const { data, error } = await client.from("sku_mappings").select("id,sku,jan_code,quantity").eq("platform", "Amazon").order("id", { ascending: true }).limit(1000).gt("id", lastId);
    if (error) throw error;
    if (!data?.length) break;
    const page = data as Mapping[];
    if (page[page.length - 1].id <= lastId) throw new Error("Invalid page order");
    mappings.push(...page.map(({ sku, jan_code, quantity }) => ({ sku, jan_code, quantity })));
    lastId = page[page.length - 1].id;
  }
  return mappings;
}

export async function readonlyCostsResponse(client: SupabaseClient, pathname: string, method: string, authorization: string | null) {
  const headers = { "Cache-Control": "no-store" };
  if (!await isReadonlyApiRequest(pathname, method, authorization)) return NextResponse.json({ error: "認証に失敗しました" }, { status: 401, headers });
  try {
    const costs = await readCosts(client);
    const sku_mappings = await readAmazonMappings(client);
    return NextResponse.json({ version: 1, ...costs, sku_mappings }, { headers });
  } catch {
    return NextResponse.json({ error: "平均原価を取得できませんでした" }, { status: 500, headers });
  }
}


