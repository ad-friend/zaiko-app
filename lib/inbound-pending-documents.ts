import { createInboundPendingClient } from "@/lib/inbound-pending-server";

type Db = ReturnType<typeof createInboundPendingClient>;
export const DOC_BUCKET = "inbound-pending-docs";
export const DOC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function ensureDocumentBucket(db: Db) {
  const { data, error } = await db.storage.getBucket(DOC_BUCKET);
  if (data) return;
  if (error && !/not found/i.test(error.message)) throw new Error(error.message);
  const result = await db.storage.createBucket(DOC_BUCKET, { public: false, fileSizeLimit: "10MB", allowedMimeTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"] });
  if (result.error && !/already exists/i.test(result.error.message)) throw new Error(result.error.message);
}
export async function documentFiles(db: Db, id: string) {
  const { data, error } = await db.storage.from(DOC_BUCKET).list(id, { limit: 100 });
  if (error) throw new Error(error.message);
  return data ?? [];
}
export async function removePendingDocuments(db: Db, id: string) {
  await ensureDocumentBucket(db);
  const files = await documentFiles(db, id);
  if (files.length) {
    const { error } = await db.storage.from(DOC_BUCKET).remove(files.map(f => `${id}/${f.name}`));
    if (error) throw new Error(error.message);
  }
}
export async function cleanupPendingDocuments(db: Db) {
  await ensureDocumentBucket(db);
  const store = db.storage.from(DOC_BUCKET);
  let offset = 0, removed = 0;
  // エラー
  const ids: string[] = [];
  for (;;) {
    const { data, error } = await store.list("", { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(error.message);
    ids.push(...(data ?? []).map(f => f.name).filter(n => DOC_ID.test(n)));
    if (!data || data.length < 100) break;
    offset += data.length;
  }
  for (const id of ids) {
    const { data, error } = await db.from("inbound_pending").select("status,registered_header_id").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data || data.registered_header_id != null || data.status === "登録済み") {
      await removePendingDocuments(db, id); removed++;
    }
  }
  return removed;
}
