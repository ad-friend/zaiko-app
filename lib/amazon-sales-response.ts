import { NextResponse } from "next/server";
import { isReadonlyApiRequest } from "./readonly-api-auth";
import { parseAmazonSalesRange } from "./amazon-sales-range";
import { AmazonSalesRangeTooLargeError, readAmazonSales } from "./amazon-sales";
import { createCompareClient } from "./amazon-order-mirror-compare-db";

const headers = { "Cache-Control": "no-store" };
export async function amazonSalesResponse(request: Request, createClient = createCompareClient, read = readAmazonSales) {
  const url = new URL(request.url);
  if (!await isReadonlyApiRequest(url.pathname, request.method, request.headers.get("authorization")))
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401, headers });
  const from = url.searchParams.get("from"), to = url.searchParams.get("to");
  if (!parseAmazonSalesRange(from, to))
    return NextResponse.json({ error: "期間が不正です" }, { status: 400, headers });
  try {
    return NextResponse.json(await read(await createClient(), from!, to!), { headers });
  } catch (error) {
    if (error instanceof AmazonSalesRangeTooLargeError)
      return NextResponse.json({ error: "読み取り行数の上限を超えました。範囲を狭めてください。" }, { status: 413, headers });
    return NextResponse.json({ error: "データの取得に失敗しました" }, { status: 500, headers });
  }
}
