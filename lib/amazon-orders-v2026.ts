export type SpClient = { callAPI: (options: any) => Promise<any> };
export function createSpClient(): SpClient {
  const { SP_API_CLIENT_ID: id, SP_API_CLIENT_SECRET: secret, SP_API_REFRESH_TOKEN: refresh, SP_API_AWS_ACCESS_KEY: access, SP_API_AWS_SECRET_KEY: key } = process.env;
  if (!id || !secret || !refresh || !access || !key) throw new Error("Amazon 取得に失敗しました");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SellingPartner = require("amazon-sp-api");
  return new SellingPartner({ region: "fe", refresh_token: refresh, credentials: { SELLING_PARTNER_APP_CLIENT_ID: id, SELLING_PARTNER_APP_CLIENT_SECRET: secret, AWS_ACCESS_KEY_ID: access, AWS_SECRET_ACCESS_KEY: key, AWS_SELLING_PARTNER_ROLE: "" }, options: { auto_request_throttled: false, retry_remote_timeout: false, debug_log: false } });
}
export async function searchOrdersPage(sp: SpClient, query: Record<string, unknown>) {
  let res;
  try { res = await sp.callAPI({ api_path: "/orders/2026-01-01/orders", method: "GET", query: { ...query, marketplaceIds: "A1VC38T7YXB528", includedData: "FULFILLMENT", maxResultsPerPage: 100 }, options: { raw_result: true } }); }
  catch (e: any) { if (Number(e?.statusCode ?? e?.status ?? e?.response?.statusCode) === 429) return { orders: [], nextToken: null, throttled: true }; throw new Error("取得に失敗しました"); }
  if (res.statusCode === 429) return { orders: [], nextToken: null, throttled: true };
  if (res.statusCode !== 200) { const e = new Error(`取得に失敗しました (HTTP ${Number(res.statusCode) || 0})`) as Error & { statusCode?: number }; e.statusCode = res.statusCode; throw e; }
  let body; try { body = typeof res.body === "string" ? JSON.parse(res.body) : res.body; } catch { throw new Error("取得に失敗しました"); }
  if (!body || !Array.isArray(body.orders)) throw new Error("取得に失敗しました");
  return { orders: body.orders, nextToken: body.pagination?.nextToken || null, throttled: false };
}
export function toMirrorRows(o: any) {
  if (!Array.isArray(o.orderItems) || o.orderItems.length === 0) throw new Error("注文の明細の取得に失敗しました");
  return { order: { order_id: o.orderId, order_status: o.fulfillment?.fulfillmentStatus, fulfillment_channel: o.fulfillment?.fulfilledBy, ordered_at: o.createdTime, amazon_updated_at: o.lastUpdatedTime, sales_channel: o.salesChannel?.channelName ?? null },
    items: (o.orderItems ?? []).map((i: any) => ({ order_id: o.orderId, order_item_id: i.orderItemId, sku: i.product?.sellerSku ?? null, asin: i.product?.asin ?? null, condition_value: i.product?.condition?.conditionType ?? null, condition_type: "不明", condition_source: "不明", condition_estimated: false, quantity: i.quantityOrdered, quantity_unshipped: i.fulfillment?.quantityUnfulfilled ?? null })) };
}
