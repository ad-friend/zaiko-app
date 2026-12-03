export type MirrorCondition = { condition: "新品" | "中古" | "不明"; source: "注文" | "出品の表" | "FBA在庫" | "不明"; estimated: boolean };
const unknown = (): MirrorCondition => ({ condition: "不明", source: "不明", estimated: false });

/** 値が複数返った SKU は、たとえ同じ状態でも確定しない。 */
export function resolveMirrorCondition(fulfilledBy: string | null, orderCondition: string | null, listingCondition: string | null, inventoryConditions: string[]): MirrorCondition {
  if (fulfilledBy === "MERCHANT") {
    if (orderCondition === "NEW") return { condition: "新品", source: "注文", estimated: false };
    if (["USED", "COLLECTIBLE", "REFURBISHED"].includes(orderCondition ?? "")) return { condition: "中古", source: "注文", estimated: false };
  }
  if (listingCondition === "New" || listingCondition === "Used") return { condition: listingCondition === "New" ? "新品" : "中古", source: "出品の表", estimated: true };
  if (listingCondition !== null || inventoryConditions.length !== 1) return unknown();
  const value = inventoryConditions[0];
  if (value === "NewItem") return { condition: "新品", source: "FBA在庫", estimated: true };
  if (/^(Used|Collectible)/.test(value) || value === "Refurbished") return { condition: "中古", source: "FBA在庫", estimated: true };
  return unknown();
}

/** 表に存在する SKU は値が不明でも在庫 API に回さない。 */
export async function loadMirrorConditions(db: any, sp: { callAPI: (options: any) => Promise<any> }, skus: string[]) {
  const unique = [...new Set(skus.filter(Boolean))];
  const listings = new Map<string, string | null>();
  const inventory = new Map<string, string[]>();
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await db.from("amazon_sku_conditions").select("sku,condition_id").in("sku", unique.slice(i, i + 100));
    if (error) throw new Error("出品の表を読めません");
    for (const row of data ?? []) listings.set(row.sku, row.condition_id ?? "");
  }
  const missing = unique.filter(s => !listings.has(s));
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    try {
      let token: string | undefined;
      do {
        const res = await sp.callAPI({ api_path: "/fba/inventory/v1/summaries", method: "GET", query: { granularityType: "Marketplace", granularityId: "A1VC38T7YXB528", marketplaceIds: "A1VC38T7YXB528", sellerSkus: batch.join(","), ...(token ? { nextToken: token } : {}) }, options: { raw_result: true } });
        if (res.statusCode !== 200) throw new Error("inventory");
        const body = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
        if (!Array.isArray(body?.payload?.inventorySummaries)) throw new Error("inventory");
        for (const row of body.payload.inventorySummaries) if (batch.includes(row.sellerSku)) inventory.set(row.sellerSku, [...(inventory.get(row.sellerSku) ?? []), row.condition ?? ""]);
        token = body.pagination?.nextToken;
      } while (token);
    } catch { for (const sku of batch) inventory.delete(sku); }
  }
  return { listings, inventory };
}
