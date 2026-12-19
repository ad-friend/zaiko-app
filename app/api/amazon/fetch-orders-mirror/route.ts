import { NextRequest, NextResponse } from "next/server";
import { REFLECTION_MODE, REFLECTION_GUARD_FROM } from "@/lib/amazon-order-reflection-config";
import { runOrdersMirror } from "@/lib/amazon-order-mirror";
import { createCompareClient, markCompare } from "@/lib/amazon-order-mirror-compare-db";
import { runReflection } from "@/lib/amazon-order-reflection-db";
import { fetchOrdersMirror } from "@/lib/amazon-order-manual-mirror";
export const maxDuration = 300;
export async function GET() { return NextResponse.json({ mode: REFLECTION_MODE }); }
export async function POST(request: NextRequest) {
  if (REFLECTION_MODE !== "入れる") return NextResponse.json({ error: "まだ切り替えていません" }, { status: 409 });
  try {
    const input = await request.json().catch(() => null);
    const result = await fetchOrdersMirror(input, { mode: REFLECTION_MODE, guardFrom: REFLECTION_GUARD_FROM, now: Date.now, mirror: window => runOrdersMirror({}, window), client: createCompareClient, mark: markCompare, reflect: runReflection });
    return NextResponse.json(result.body, { status: result.status });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "注文の取得に失敗しました" }, { status: 500 }); }
}
