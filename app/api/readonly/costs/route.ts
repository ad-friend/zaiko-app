import { supabase } from "@/lib/supabase";
import { readonlyCostsResponse } from "@/lib/readonly-api-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  return readonlyCostsResponse(supabase, new URL(request.url).pathname, request.method, request.headers.get("authorization"));
}
