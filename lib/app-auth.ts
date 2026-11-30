/**
 * 在庫アプリのログイン（2026-11-30 相談-14）。
 * - 人：合い言葉（Vercel の環境変数 APP_LOGIN_PASSWORD）でログインし、署名つきのクッキーを 90 日持つ。
 * - PC の自動処理：今ある合い言葉（CRON_SECRET・INBOUND_IMPORT_SECRET・TRENDS_IMPORT_SECRET）の Bearer で通す。
 * クッキーの署名の鍵は CRON_SECRET。合い言葉を変えると、今までのログインはすべて切れる。
 * proxy.ts とログインの API の両方から使うため、Web Crypto だけで書く。
 */

export const SESSION_COOKIE = "zaiko_session";
export const SESSION_MAX_AGE_SEC = 90 * 24 * 60 * 60;

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", k, enc.encode(message)));
}

/** 長さが違っても時間で中身が分からないように比べる（両方を SHA-256 にしてから 1 文字ずつ） */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

function loginConfig(): { password: string; signingKey: string } | null {
  const password = process.env.APP_LOGIN_PASSWORD ?? "";
  const signingKey = process.env.CRON_SECRET ?? "";
  if (!password || !signingKey) return null;
  return { password, signingKey };
}

export function isLoginConfigured(): boolean {
  return loginConfig() !== null;
}

async function signature(exp: number, cfg: { password: string; signingKey: string }): Promise<string> {
  return hmacHex(cfg.signingKey, `zaiko-login-v1.${exp}.${await sha256Hex(cfg.password)}`);
}

/** 合い言葉が合えばクッキーの値を返す。合わなければ null */
export async function createSessionIfPasswordMatches(input: string): Promise<string | null> {
  const cfg = loginConfig();
  if (!cfg) return null;
  if (!(await safeEqual(input, cfg.password))) return null;
  const exp = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC;
  return `${exp}.${await signature(exp, cfg)}`;
}

export async function isValidSession(token: string | undefined): Promise<boolean> {
  const cfg = loginConfig();
  if (!cfg || !token) return false;
  const m = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  return safeEqual(m[2], await signature(exp, cfg));
}

/** PC の自動処理の合い言葉（Bearer）なら true */
export async function isMachineBearer(authorization: string | null): Promise<boolean> {
  if (!authorization || !authorization.startsWith("Bearer ")) return false;
  const given = authorization.slice("Bearer ".length);
  if (!given) return false;
  const secrets = [process.env.CRON_SECRET, process.env.INBOUND_IMPORT_SECRET, process.env.TRENDS_IMPORT_SECRET].filter(
    (s): s is string => typeof s === "string" && s.length > 0,
  );
  let ok = false;
  for (const s of secrets) if (await safeEqual(given, s)) ok = true;
  return ok;
}

/** 在庫アプリが自分の API を呼ぶとき（cron の中など）に付ける合い言葉。proxy を通すため */
export function internalAuthHeaders(): Record<string, string> {
  const s = process.env.CRON_SECRET;
  return s ? { Authorization: `Bearer ${s}` } : {};
}
