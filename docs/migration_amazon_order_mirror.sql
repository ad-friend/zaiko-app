BEGIN;
CREATE TABLE IF NOT EXISTS public.amazon_order_heads (
  order_id text PRIMARY KEY, order_status text NOT NULL,
  fulfillment_channel text NOT NULL CHECK (fulfillment_channel IN ('AMAZON','MERCHANT')),
  ordered_at timestamptz NOT NULL, amazon_updated_at timestamptz NOT NULL,
  sales_channel text, mirrored_at timestamptz NOT NULL DEFAULT now(),
  reflection_status text NOT NULL DEFAULT '照合だけ', reflection_reason text, seen_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.amazon_order_head_items (
  order_id text NOT NULL REFERENCES public.amazon_order_heads(order_id) ON DELETE CASCADE,
  order_item_id text NOT NULL, sku text, asin text, condition_value text,
  condition_type text NOT NULL CHECK (condition_type IN ('新品','中古','不明')),
  condition_source text NOT NULL CHECK (condition_source IN ('注文','出品の表','FBA在庫','不明')),
  condition_estimated boolean NOT NULL, condition_decided_at timestamptz NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 0),
  quantity_unshipped integer CHECK (quantity_unshipped >= 0), PRIMARY KEY (order_id, order_item_id)
);
CREATE TABLE IF NOT EXISTS public.amazon_order_mirror_state (
  key text PRIMARY KEY, value jsonb, lock_owner text, lock_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.amazon_order_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.amazon_order_head_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.amazon_order_mirror_state ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.amazon_order_mirror_try_lock(p_owner text, p_ttl_seconds int)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF p_owner IS NULL OR btrim(p_owner) = '' OR p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN RETURN false; END IF;
  INSERT INTO public.amazon_order_mirror_state AS s (key, lock_owner, lock_until, updated_at)
  VALUES ('lock', p_owner, clock_timestamp() + make_interval(secs => p_ttl_seconds), clock_timestamp())
  ON CONFLICT (key) DO UPDATE SET lock_owner = EXCLUDED.lock_owner, lock_until = EXCLUDED.lock_until, updated_at = EXCLUDED.updated_at
  WHERE s.lock_until IS NULL OR s.lock_until <= clock_timestamp() OR s.lock_owner = p_owner;
  RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.amazon_order_mirror_set_state(p_owner text, p_key text, p_value jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_owner text; v_until timestamptz;
BEGIN
  IF p_owner IS NULL OR p_key IS NULL OR p_key = 'lock' THEN RETURN false; END IF;
  SELECT lock_owner, lock_until INTO v_owner, v_until FROM public.amazon_order_mirror_state WHERE key = 'lock' FOR UPDATE;
  IF NOT FOUND OR v_owner IS DISTINCT FROM p_owner OR v_until IS NULL OR v_until <= clock_timestamp() THEN RETURN false; END IF;
  INSERT INTO public.amazon_order_mirror_state (key, value, updated_at) VALUES (p_key, p_value, clock_timestamp())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  RETURN true;
END $$;
CREATE OR REPLACE FUNCTION public.amazon_order_mirror_release(p_owner text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  UPDATE public.amazon_order_mirror_state SET lock_owner = NULL, lock_until = NULL, updated_at = clock_timestamp()
  WHERE key = 'lock' AND lock_owner = p_owner;
END $$;

DROP FUNCTION IF EXISTS public.amazon_order_mirror_save(jsonb, jsonb);
CREATE OR REPLACE FUNCTION public.amazon_order_mirror_save(p_owner text, p_order jsonb, p_items jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_head public.amazon_order_heads%ROWTYPE; v_id text := p_order->>'order_id';
  v_updated timestamptz := (p_order->>'amazon_updated_at')::timestamptz;
  v_exists boolean; v_old jsonb; v_new jsonb; v_owner text; v_until timestamptz;
BEGIN
  SELECT lock_owner, lock_until INTO v_owner, v_until FROM public.amazon_order_mirror_state WHERE key = 'lock' FOR SHARE;
  IF NOT FOUND OR p_owner IS NULL OR v_owner IS DISTINCT FROM p_owner OR v_until IS NULL OR v_until <= clock_timestamp() THEN RETURN '鍵を失った'; END IF;
  IF v_id IS NULL OR btrim(v_id) = '' OR v_updated IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION '注文番号・更新日時・明細が必要です';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('amazon_order_mirror:' || v_id, 0));
  SELECT * INTO v_head FROM public.amazon_order_heads WHERE order_id = v_id FOR UPDATE;
  v_exists := FOUND;
  IF v_exists AND v_updated < v_head.amazon_updated_at THEN RETURN '古いので無視'; END IF;
  IF v_exists AND v_updated = v_head.amazon_updated_at THEN
    SELECT coalesce(jsonb_agg(jsonb_build_array(order_item_id, sku, asin, condition_value, condition_type, condition_source, quantity, quantity_unshipped) ORDER BY order_item_id), '[]'::jsonb)
      INTO v_old FROM public.amazon_order_head_items WHERE order_id = v_id;
    SELECT coalesce(jsonb_agg(jsonb_build_array(x.order_item_id, x.sku, x.asin, x.condition_value, x.condition_type, x.condition_source, x.quantity, x.quantity_unshipped) ORDER BY x.order_item_id), '[]'::jsonb)
      INTO v_new FROM jsonb_to_recordset(p_items) AS x(order_item_id text, sku text, asin text, condition_value text, condition_type text, condition_source text, quantity integer, quantity_unshipped integer);
    IF v_head.order_status IS DISTINCT FROM p_order->>'order_status'
      OR v_head.fulfillment_channel IS DISTINCT FROM p_order->>'fulfillment_channel'
      OR v_head.ordered_at IS DISTINCT FROM (p_order->>'ordered_at')::timestamptz
      OR v_head.sales_channel IS DISTINCT FROM p_order->>'sales_channel' OR v_old IS DISTINCT FROM v_new THEN
      UPDATE public.amazon_order_heads SET reflection_reason = '同じ時刻で中身が違う' WHERE order_id = v_id;
      RETURN '同じ時刻で中身が違う';
    END IF;
    RETURN '同じ';
  END IF;
  IF v_exists THEN
    UPDATE public.amazon_order_heads SET order_status = p_order->>'order_status', fulfillment_channel = p_order->>'fulfillment_channel',
      ordered_at = (p_order->>'ordered_at')::timestamptz, amazon_updated_at = v_updated, sales_channel = p_order->>'sales_channel',
      mirrored_at = now(), reflection_reason = NULL WHERE order_id = v_id;
    DELETE FROM public.amazon_order_head_items WHERE order_id = v_id;
  ELSE
    INSERT INTO public.amazon_order_heads (order_id, order_status, fulfillment_channel, ordered_at, amazon_updated_at, sales_channel)
    VALUES (v_id, p_order->>'order_status', p_order->>'fulfillment_channel', (p_order->>'ordered_at')::timestamptz, v_updated, p_order->>'sales_channel');
  END IF;
  INSERT INTO public.amazon_order_head_items (order_id, order_item_id, sku, asin, condition_value, condition_type, condition_source, condition_estimated, condition_decided_at, quantity, quantity_unshipped)
  SELECT v_id, x.order_item_id, x.sku, x.asin, x.condition_value, x.condition_type, x.condition_source, x.condition_estimated, x.condition_decided_at, x.quantity, x.quantity_unshipped
  FROM jsonb_to_recordset(p_items) AS x(order_item_id text, sku text, asin text, condition_value text, condition_type text, condition_source text, condition_estimated boolean, condition_decided_at timestamptz, quantity integer, quantity_unshipped integer);
  IF v_exists THEN RETURN '更新した'; ELSE RETURN '新しく写した'; END IF;
END $$;

REVOKE ALL ON public.amazon_order_heads, public.amazon_order_head_items, public.amazon_order_mirror_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.amazon_order_mirror_try_lock(text, integer), public.amazon_order_mirror_set_state(text, text, jsonb), public.amazon_order_mirror_release(text), public.amazon_order_mirror_save(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.amazon_order_heads, public.amazon_order_head_items, public.amazon_order_mirror_state TO service_role;
GRANT EXECUTE ON FUNCTION public.amazon_order_mirror_try_lock(text, integer), public.amazon_order_mirror_set_state(text, text, jsonb), public.amazon_order_mirror_release(text), public.amazon_order_mirror_save(text, jsonb, jsonb) TO service_role;
COMMIT;
