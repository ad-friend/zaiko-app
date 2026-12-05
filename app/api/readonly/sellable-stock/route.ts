import { NextResponse } from "next/server";
import { isReadonlyApiRequest } from "@/lib/readonly-api-auth";
import { createCompareClient } from "@/lib/amazon-order-mirror-compare-db";
import { buildSellableStock } from "@/lib/sellable-stock-read";

export const dynamic = "force-dynamic";
export const maxDuration = 90;
const headers = { "Cache-Control": "no-store" };
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!await isReadonlyApiRequest(url.pathname, request.method, request.headers.get("authorization"))) return NextResponse.json({ error: "認証に失敗しました" }, { status: 401, headers });
  try {
    const db = await createCompareClient();
    const result = await buildSellableStock({ db });
    return NextResponse.json(result, { status: result.ok ? 200 : 500, headers });
  } catch {
    return NextResponse.json({ ok: false, reason: "データの取得に失敗しました" }, { status: 500, headers });
  }
}
