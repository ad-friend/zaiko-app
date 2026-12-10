import { NextResponse } from "next/server";
import { createCompareClient } from "@/lib/amazon-order-mirror-compare-db";
import { buildSellableStock } from "@/lib/sellable-stock-read";

export const dynamic = "force-dynamic";
export const maxDuration = 90;
const headers = { "Cache-Control": "no-store" };
export async function GET() {
  try {
    const db = await createCompareClient();
    const result = await buildSellableStock({ db, includeWatch: true });
    return NextResponse.json(result, { status: result.ok ? 200 : 500, headers });
  } catch {
    return NextResponse.json({ ok: false, reason: "データの取得に失敗しました" }, { status: 500, headers });
  }
}
