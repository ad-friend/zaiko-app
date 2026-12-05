import { NextRequest, NextResponse } from "next/server";
import { createInboundPendingClient, requireInboundImportAuth } from "@/lib/inbound-pending-server";
import { DOC_BUCKET, DOC_ID, documentFiles, ensureDocumentBucket } from "@/lib/inbound-pending-documents";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(_req: NextRequest, context: Context) {
  const { id } = await context.params;
  if (!DOC_ID.test(id)) return bad("エラー");
  try {
    const db = createInboundPendingClient();
    const { data: row, error } = await db.from("inbound_pending").select("status,registered_header_id").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row || row.registered_header_id != null || row.status === "登録済み") return bad("エラー", 404);
    await ensureDocumentBucket(db);
    const files = await documentFiles(db, id);
    const documents = [];
    for (const file of files) {
      const { data, error: e } = await db.storage.from(DOC_BUCKET).createSignedUrl(`${id}/${file.name}`, 600);
      if (e || !data) throw new Error(e?.message ?? "URLエラー");
      documents.push({ name: file.name, url: data.signedUrl });
    }
    return NextResponse.json({ documents });
  } catch (e) { return bad(e instanceof Error ? e.message : "エラー", 500); }
}

export async function POST(req: NextRequest, context: Context) {
  const auth = requireInboundImportAuth(req.headers.get("authorization"));
  if (auth !== 200) return bad(auth === 500 ? "エラー" : "Unauthorized", auth);
  const { id } = await context.params;
  if (!DOC_ID.test(id)) return bad("エラー");
  let body: { name?: unknown; type?: unknown; size?: unknown };
  try { body = await req.json(); } catch { return bad("JSONエラー"); }
  const name = body.name, type = body.type, size = body.size;
  if (typeof name !== "string" || !/^[0-9]{1,2}_[a-zA-Z0-9_.-]{1,180}$/.test(name) || name.includes("..")) return bad("エラー");
  const ext: Record<string, string[]> = { "application/pdf": ["pdf"], "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"] };
  if (typeof type !== "string" || !ext[type]?.includes(name.split(".").pop()?.toLowerCase() ?? "") || typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > 10 * 1024 * 1024) return bad("エラー");
  try {
    const db = createInboundPendingClient();
    const { data: row, error } = await db.from("inbound_pending").select("status,registered_header_id").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row || row.registered_header_id != null || row.status === "登録済み" || row.status === "未着") return bad("エラー", 409);
    await ensureDocumentBucket(db);
    const files = await documentFiles(db, id);
    if (files.some(f => f.name === name)) return NextResponse.json({ exists: true });
    if (files.length >= 10) return bad("エラー10エラー", 409);
    const { data, error: e } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(`${id}/${name}`);
    if (e || !data) throw new Error(e?.message ?? "URLエラー");
    return NextResponse.json({ url: data.signedUrl });
  } catch (e) { return bad(e instanceof Error ? e.message : "エラー", 500); }
}
