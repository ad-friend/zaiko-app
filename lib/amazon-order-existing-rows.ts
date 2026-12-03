import type { ExistingOrderRow } from "./amazon-order-fetch-merge";

type ReadResult = { data: ExistingOrderRow[] | null; count: number | null; error: unknown };
type ExistingRowsClient = {
  from(table: "amazon_orders"): {
    select(columns: string, options: { count: "exact" }): {
      in(column: "amazon_order_id", values: string[]): {
        limit(count: number): PromiseLike<ReadResult>;
      };
    };
  };
};

export async function readExistingOrderRows(supabase: ExistingRowsClient, orderIds: string[]): Promise<ExistingOrderRow[]> {
  const rows: ExistingOrderRow[] = [];
  for (let i = 0; i < orderIds.length; i += 100) {
    const { data, count, error } = await supabase.from("amazon_orders")
      .select("id, amazon_order_id, sku, line_index, quantity, jan_code, asin", { count: "exact" })
      .in("amazon_order_id", orderIds.slice(i, i + 100))
      .limit(1000);
    if (error) throw error;
    if (!data || data.length !== count || data.length >= 1000) {
      throw new Error("既存注文の行をすべて読み取れませんでした。");
    }
    rows.push(...data);
  }
  return rows;
}

export function formatOrderFetchError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "code" in error && "message" in error &&
      typeof error.code === "string" && typeof error.message === "string") {
    return `DB エラー ${error.code}: ${error.message}`;
  }
  return "注文の取得・保存に失敗しました。";
}
