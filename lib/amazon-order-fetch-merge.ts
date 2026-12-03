export type FetchOrderRow = {
  amazon_order_id: string; sku: string; line_index: number; quantity: number;
  condition_id: string; reconciliation_status: string; jan_code: string | null; asin: string | null;
};
export type ExistingOrderRow = Pick<FetchOrderRow, "amazon_order_id" | "sku" | "line_index" | "quantity" | "jan_code" | "asin"> & { id: number };
type Fill = { id: number; column: "jan_code" | "asin"; value: string };

export function mergeFetchedOrders(rows: FetchOrderRow[], existingRows: ExistingOrderRow[]) {
  const insertRows: FetchOrderRow[] = [];
  const fills: Fill[] = [];
  const differenceOrderIds: string[] = [];
  const orderIds = new Set(rows.map((row) => row.amazon_order_id));
  for (const orderId of orderIds) {
    const incoming = rows.filter((row) => row.amazon_order_id === orderId);
    const existing = existingRows.filter((row) => row.amazon_order_id === orderId);
    if (existing.length === 0) {
      insertRows.push(...incoming.map((row) => ({ ...row, reconciliation_status: "pending" })));
      continue;
    }
    const totals = (items: Array<{ sku: string; quantity: number }>) => {
      const result = new Map<string, number>();
      for (const item of items) result.set(item.sku, (result.get(item.sku) ?? 0) + item.quantity);
      return result;
    };
    const before = totals(existing), after = totals(incoming);
    if (existing.length !== incoming.length || before.size !== after.size ||
        [...before].some(([sku, quantity]) => after.get(sku) !== quantity)) {
      differenceOrderIds.push(orderId);
      continue;
    }
    for (const current of existing) {
      const matchingExisting = existing.filter((row) => row.sku === current.sku);
      const matchingIncoming = incoming.filter((row) => row.sku === current.sku);
      if (matchingExisting.length !== 1 || matchingIncoming.length !== 1) continue;
      for (const column of ["jan_code", "asin"] as const) {
        const value = matchingIncoming[0][column];
        if (!current[column]?.trim() && value?.trim()) fills.push({ id: current.id, column, value });
      }
    }
  }
  return { insertRows, fills, differenceOrderIds };
}
