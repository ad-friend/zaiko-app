BEGIN;
DROP FUNCTION IF EXISTS public.amazon_order_reflection_targets(integer);
DROP INDEX IF EXISTS public.amazon_order_heads_reflection_pending_idx;
ALTER TABLE public.amazon_order_heads DROP COLUMN IF EXISTS reflected_updated_at;
COMMIT;
