import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

const valid = (v: unknown): v is string => typeof v === "string" && /^[0-9]{13}$/.test(v);

async function membership(jan: string) {
  const result = await supabase.from("jan_group_jans").select("group_id").eq("jan", jan).is("removed_at", null).maybeSingle();
  if (result.error) throw result.error;
  return result.data?.group_id as string | undefined;
}

export async function GET(request: NextRequest) {
  try {
    const jan = request.nextUrl.searchParams.get("jan")?.trim();
    if (!valid(jan)) return NextResponse.json({ error: "JAN は13桁の数字で指定してください" }, { status: 400 });
    const id = await membership(jan);
    if (!id) return NextResponse.json({ group: null, members: [] });
    const group = await supabase.from("jan_groups").select("id,name,active").eq("id", id).maybeSingle();
    if (group.error) throw group.error;
    if (!group.data?.active) return NextResponse.json({ group: null, members: [] });
    const members = await supabase.from("jan_group_jans").select("jan").eq("group_id", id).is("removed_at", null).order("id");
    if (members.error) throw members.error;
    const jans = (members.data ?? []).map(row => row.jan as string);
    const products = await supabase.from("products").select("jan_code,product_name,model_number").in("jan_code", jans);
    if (products.error) throw products.error;
    return NextResponse.json({ group: group.data, members: jans.map(j => ({ jan: j, ...(products.data ?? []).find(p => p.jan_code === j) })) });
  } catch (e: any) { return NextResponse.json({ error: e.message || "取得できませんでした" }, { status: 500 }); }
}

async function mutate(request: NextRequest, remove: boolean) {
  try {
    const body = await request.json();
    const jans: unknown[] = remove || body.group_id ? [body.jan] : body.jans;
    if (!Array.isArray(jans) || !jans.every(valid) || (remove || body.group_id ? jans.length !== 1 : jans.length < 2 || new Set(jans).size !== jans.length))
      return NextResponse.json({ error: "異なる13桁の JAN を指定してください" }, { status: 400 });
    if (!remove) for (const jan of jans as string[]) {
      const id = await membership(jan);
      if (id) {
        const group = await supabase.from("jan_groups").select("name").eq("id", id).maybeSingle();
        if (group.error) throw group.error;
        const product = await supabase.from("products").select("product_name").eq("jan_code", jan).maybeSingle();
        if (product.error) throw product.error;
        return NextResponse.json({ error: `${jan}（${product.data?.product_name || "商品名未登録"}）は既にまとまり ${group.data?.name || id} にあります` }, { status: 409 });
      }
    }
    const result = await supabase.rpc("manage_jan_group", { p_action: remove ? "remove" : body.group_id ? "add" : "create", p_group_id: body.group_id || null, p_jans: jans });
    if (result.error) {
      if (result.error.code === "23505") {
        for (const jan of jans as string[]) {
          const id = await membership(jan);
          if (!id) continue;
          const [group, product] = await Promise.all([
            supabase.from("jan_groups").select("name").eq("id", id).maybeSingle(),
            supabase.from("products").select("product_name").eq("jan_code", jan).maybeSingle(),
          ]);
          if (group.error) throw group.error;
          if (product.error) throw product.error;
          return NextResponse.json({ error: `${jan}（${product.data?.product_name || "商品名未登録"}）は既にまとまり ${group.data?.name || id} にあります` }, { status: 409 });
        }
        return NextResponse.json({ error: "他の操作で JAN が追加されました。再読込してください" }, { status: 409 });
      }
      throw result.error;
    }
    return NextResponse.json({ ok: true, group_id: result.data });
  } catch (e: any) { return NextResponse.json({ error: `${e.message || "保存できませんでした"}。通信が途切れた場合、保存結果を確認できません。再読込してください` }, { status: 500 }); }
}
export const POST = (request: NextRequest) => mutate(request, false);
export const DELETE = (request: NextRequest) => mutate(request, true);
