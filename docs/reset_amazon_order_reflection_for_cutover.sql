-- 切替時：反映済みの印を消し、全注文を入れるモードで再判断する。
UPDATE amazon_order_heads SET reflected_updated_at = NULL;
