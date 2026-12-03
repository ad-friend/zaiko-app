BEGIN;
DROP FUNCTION IF EXISTS public.amazon_order_mirror_save(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.amazon_order_mirror_release(text);
DROP FUNCTION IF EXISTS public.amazon_order_mirror_set_state(text, text, jsonb);
DROP FUNCTION IF EXISTS public.amazon_order_mirror_try_lock(text, integer);
DROP TABLE IF EXISTS public.amazon_order_head_items;
DROP TABLE IF EXISTS public.amazon_order_heads;
DROP TABLE IF EXISTS public.amazon_order_mirror_state;
COMMIT;
