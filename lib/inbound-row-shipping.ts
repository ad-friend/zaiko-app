type ShippingRow = { id: string; basePrice: number; quantity: number };

export function moveRowToShipping<T extends ShippingRow>(rows: T[], id: string, totalPurchaseRaw: string, shippingRaw: string):
  | { ok: true; rows: T[]; totalPurchase: string; shipping: string; amount: number }
  | { ok: false; reason: string } {
  const row = rows.find((item) => item.id === id);
  if (!row) return { ok: false, reason: "対象の行が見つかりません" };
  if (!Number.isFinite(row.basePrice) || !Number.isFinite(row.quantity) || row.basePrice <= 0 || row.quantity <= 0) {
    return { ok: false, reason: "単価と数量は0より大きい数を入力してください" };
  }
  const amount = Math.round(row.basePrice * row.quantity);
  if (!Number.isFinite(amount)) return { ok: false, reason: "行の金額を計算できません" };
  const total = Number(totalPurchaseRaw);
  if (totalPurchaseRaw.trim() !== "" && !Number.isFinite(total)) return { ok: false, reason: "仕入総額を数値で入力してください" };
  if (totalPurchaseRaw.trim() !== "" && total - amount < 0) return { ok: false, reason: "仕入総額より大きい行は送料にできません" };
  const shippingNumber = Number(shippingRaw);
  return {
    ok: true,
    rows: rows.filter((item) => item.id !== id),
    totalPurchase: totalPurchaseRaw.trim() === "" ? totalPurchaseRaw : String(total - amount),
    shipping: String((Number.isFinite(shippingNumber) ? shippingNumber : 0) + amount),
    amount,
  };
}
