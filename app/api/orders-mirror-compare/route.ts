import { NextResponse } from "next/server";
import { createCompareClient, readDaily } from "@/lib/amazon-order-mirror-compare-db";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const db = await createCompareClient();
    const { data, error } = await db.from("amazon_order_mirror_state").select("key").like("key", "compare:daily:____-__-__").order("key", { ascending: false }).limit(1);
    if (error) throw error;
    const date = data?.[0]?.key.slice(-10);
    return NextResponse.json(date ? { date, result: await readDaily(db, date) } : null, { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ error: "照合結果を取得できませんでした" }, { status: 500 }); }
}
