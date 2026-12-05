import { NextRequest, NextResponse } from "next/server";
import { createInboundPendingClient, requireInboundImportAuth } from "@/lib/inbound-pending-server";
import { cleanupPendingDocuments } from "@/lib/inbound-pending-documents";
export const dynamic = "force-dynamic";
export async function POST(req: NextRequest) {
  const auth = requireInboundImportAuth(req.headers.get("authorization"));
  if (auth !== 200) return NextResponse.json({ error: auth === 500 ? "エラー" : "Unauthorized" }, { status: auth });
  try { return NextResponse.json({ ok: true, removed: await cleanupPendingDocuments(createInboundPendingClient()) }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "エラー" }, { status: 500 }); }
}
