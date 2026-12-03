import { NextResponse } from "next/server";
import { isReadonlyApiRequest } from "@/lib/readonly-api-auth";
import { createCompareClient, calculateCompare, readDaily } from "@/lib/amazon-order-mirror-compare-db";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!await isReadonlyApiRequest(url.pathname, request.method, request.headers.get("authorization"))) return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  const date = url.searchParams.get("date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "日付が不正です" }, { status: 400 });
  try { const db = await createCompareClient(); const result = date ? await readDaily(db, date) : await calculateCompare(db); return NextResponse.json(result, { headers: { "Cache-Control": "no-store" }, status: result ? 200 : 404 }); }
  catch { return NextResponse.json({ complete: false, reason: "読み取りに失敗しました" }, { status: 500 }); }
}
