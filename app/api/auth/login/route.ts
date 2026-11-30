import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_MAX_AGE_SEC, createSessionIfPasswordMatches, isLoginConfigured } from "@/lib/app-auth";

/** POST { password } … 合い言葉が合えばログインのクッキーを付ける（2026-11-30 相談-14） */
export async function POST(req: Request) {
  if (!isLoginConfigured()) {
    return NextResponse.json({ error: "合い言葉がまだ設定されていません（Vercel の APP_LOGIN_PASSWORD）。" }, { status: 500 });
  }
  let password = "";
  try {
    const body = (await req.json()) as { password?: unknown };
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    password = "";
  }
  const token = password ? await createSessionIfPasswordMatches(password) : null;
  if (!token) {
    await new Promise((r) => setTimeout(r, 1000)); // 総当たりを遅くする
    return NextResponse.json({ error: "合い言葉が違います。" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
  return res;
}
