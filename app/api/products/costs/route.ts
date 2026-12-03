import { supabase } from "@/lib/supabase";
import { costsResponse } from "@/lib/inventory-average-cost";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() { return costsResponse(supabase); }
