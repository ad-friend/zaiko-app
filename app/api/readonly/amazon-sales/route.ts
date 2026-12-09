import { amazonSalesResponse } from "@/lib/amazon-sales-response";

export const dynamic = "force-dynamic";
export const maxDuration = 90;
export async function GET(request: Request) {
  return amazonSalesResponse(request);
}
