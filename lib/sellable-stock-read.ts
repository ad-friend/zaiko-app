export type KanriFbaResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: string };

/** 02 の鍵や通信エラーの内容を呼び出し元に漏らさない。 */
export async function fetchKanriFba(options: {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
} = {}): Promise<KanriFbaResult> {
  const env = options.env ?? process.env;
  const url = env.KANRI_FBA_URL;
  const clientId = env.KANRI_ACCESS_CLIENT_ID;
  const clientSecret = env.KANRI_ACCESS_CLIENT_SECRET;
  const key = env.KANRI_READONLY_KEY;
  if (!url || !clientId || !clientSecret || !key) return { ok: false, reason: "02 の接続設定が不足しています" };
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers: { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret, Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== 200) return { ok: false, reason: `02 の取得に失敗しました（HTTP ${response.status}）` };
    try {
      const data: unknown = await response.json();
      if (typeof data === "object" && data !== null && "status" in data && data.status === "not_fetched") return { ok: false, reason: "02 のデータは未取得です" };
      return { ok: true, data };
    }
    catch { return { ok: false, reason: "02 の応答が JSON ではありません" }; }
  } catch {
    return { ok: false, reason: "02 に接続できませんでした" };
  }
}


// DB の列・値と主キーは 00 が本番の SQL で確かめる。DB 読み取りは未実装。
