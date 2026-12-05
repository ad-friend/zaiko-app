-- M-03 04 影の反映 経路の名前の直しのあと、対象外にした注文を1回だけ判定し直す
-- 新しい窓口の経路の名前は「AMAZON」で、前の条件（Amazon.co.jp）では全部が「影：対象外」になっていた。
-- その印（reflected_updated_at）だけを空にする。amazon_orders・在庫・写しの中身は変えない。次の5分ごとの回から順に判定し直す（1回200件まで）。
UPDATE public.amazon_order_heads
   SET reflected_updated_at = NULL
 WHERE reflection_status = '影：対象外'
   AND sales_channel = 'AMAZON';
-- 確かめ（直した件数）：SELECT count(*) FROM public.amazon_order_heads WHERE reflected_updated_at IS NULL;
