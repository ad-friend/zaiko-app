import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/app-auth";

/** POST … ログアウト（クッキーを消す。2026-11-30 相談-14） */
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
