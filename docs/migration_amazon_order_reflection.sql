BEGIN;
ALTER TABLE public.amazon_order_heads ADD COLUMN IF NOT EXISTS reflected_updated_at timestamptz;
CREATE INDEX IF NOT EXISTS amazon_order_heads_reflection_pending_idx ON public.amazon_order_heads (amazon_updated_at) WHERE reflected_updated_at IS DISTINCT FROM amazon_updated_at;
CREATE OR REPLACE FUNCTION public.amazon_order_reflection_targets(p_limit int)
RETURNS TABLE(order_id text, amazon_updated_at timestamptz) LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
 SELECT h.order_id, h.amazon_updated_at FROM public.amazon_order_heads h WHERE h.reflected_updated_at IS DISTINCT FROM h.amazon_updated_at ORDER BY h.amazon_updated_at, h.order_id LIMIT greatest(p_limit, 0)
$$;
REVOKE ALL ON FUNCTION public.amazon_order_reflection_targets(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.amazon_order_reflection_targets(integer) TO service_role;
COMMIT;
