import { supabase } from "@/lib/supabase";
import { costsResponse } from "@/lib/inventory-average-cost";

export const dynamic = "force-dynamic";

export async function GET() { return costsResponse(supabase); }
