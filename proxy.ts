import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isReadonlyApiRequest } from "@/lib/readonly-api-auth";
import { SESSION_COOKIE, isMachineBearer, isValidSession } from "@/lib/app-auth";

/**
 * 在庫アプリのログイン（2026-11-30 相談-14）。
 * ログインしていない人は、画面ならログイン画面へ、API なら 401。
 * PC の自動処理は今ある合い言葉の Bearer で通す（各 API の中の合い言葉の確かめはそのまま残す）。
 */
const PUBLIC_PATHS = new Set(["/login", "/api/auth/login", "/api/auth/logout"]);
// public フォルダの直下の画像・バーコード読み取りの wasm（API は名前が画像でも通さない。Codex 確認 v1 の指摘）
const PUBLIC_ASSET = /^\/(?:favicon\.ico|zxing_reader\.wasm|[^/]+\.(?:png|svg|jpg|jpeg|gif|webp|ico))$/;

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (PUBLIC_PATHS.has(pathname)) return NextResponse.next();
  if (!pathname.startsWith("/api/") && PUBLIC_ASSET.test(pathname)) return NextResponse.next();

  if (await isValidSession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (await isMachineBearer(request.headers.get("authorization"))) return NextResponse.next();

  if (await isReadonlyApiRequest(pathname, request.method, request.headers.get("authorization"))) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "ログインしてください。" }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Next.js の部品（JS・CSS・画像の最適化）は proxy を通さない。public の画像・wasm は上の PUBLIC_ASSET で通す
  matcher: ["/((?!_next/static|_next/image).*)"],
};
