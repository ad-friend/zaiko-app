import { amazonSalesResponse } from "@/lib/amazon-sales-response";
import { createCompareClient } from "@/lib/amazon-order-mirror-compare-db";
import { amazonSalesDiagnosticResponse, readAmazonSales } from "@/lib/amazon-sales";

export const dynamic = "force-dynamic";
export const maxDuration = 90;
export async function GET(request: Request) {
  return amazonSalesDiagnosticResponse(request, amazonSalesResponse, createCompareClient, readAmazonSales);
}
