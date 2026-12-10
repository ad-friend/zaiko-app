import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { normalizeOrderCondition, normalizeStockCondition } from "@/lib/amazon-condition-match";

// 在庫一覧の切り替え（app/api/infer-jan/route.ts の appendConditionMemo）と同じ：internal_note、なければ admin_memo に1行足す
async function appendConditionMemo(id: number, message: string) {
  for (const column of ["internal_note", "admin_memo"]) {
    try {
      const result = await supabase.from("inbound_items").select(`id, ${column}`).eq("id", id).maybeSingle();
      if (result.error || !result.data) continue;
      const previous = String((result.data as unknown as Record<string, unknown>)[column] ?? "").trim();
      const updated = await supabase.from("inbound_items").update({ [column]: [previous, message].filter(Boolean).join("\n") }).eq("id", id);
      if (!updated.error) return;
    } catch { /* 次の記録先を試す */ }
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const orderId = String(body.amazon_order_id ?? "").trim();
    const stockId = Number(body.inbound_item_id);
    if (!orderId || !Number.isInteger(stockId) || stockId < 1 || typeof body.expected_condition !== "string") {
      return NextResponse.json({ error: "注文と在庫を指定してください。" }, { status: 400 });
    }
    let query = supabase.from("amazon_orders").select("condition_id, amazon_order_id").eq("amazon_order_id", orderId);
    if (body.order_row_id) query = query.eq("id", body.order_row_id);
    else if (body.sku) query = query.eq("sku", body.sku);
    const { data: order, error: orderError } = await query.maybeSingle();
    const target = normalizeOrderCondition(order?.condition_id);
    const from = normalizeStockCondition(body.expected_condition);
    if (orderError || !order || !target || !from || target === from) {
      return NextResponse.json({ error: "注文または在庫の区分を確認できません。" }, { status: 400 });
    }
    // 在庫一覧の切り替え（12/5）・入庫の登録と同じ書き方（new／used）にそろえる
    const value = target;
    const escaped = orderId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const { data, error } = await supabase.from("inbound_items").update({ condition_type: value })
      .eq("id", stockId).eq("condition_type", body.expected_condition)
      .is("settled_at", null).is("parent_item_id", null).is("exit_type", null)
      .or(`order_id.is.null,order_id.eq."",order_id.eq."${escaped}"`).select("id");
    if (error) throw error;
    if (!data?.length) return NextResponse.json({ error: "在庫の状態が変わったため区分を修正できません。" }, { status: 409 });
    const label = (v: string) => normalizeStockCondition(v) === "new" ? "新品" : normalizeStockCondition(v) === "used" ? "中古" : v;
    const date = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    await appendConditionMemo(stockId, `${date} ${label(body.expected_condition)}→${label(value)}（Amazon照合で直して紐づけ・注文 ${orderId}）`);
    console.log("[AmazonStockConditionCorrection]", { at: new Date().toISOString(), inbound_item_id: stockId, from: body.expected_condition, to: value, amazon_order_id: orderId });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "区分の修正に失敗しました。" }, { status: 500 });
  }
}
