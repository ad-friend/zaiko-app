-- 実行しない案。事前に各商品の同一性と既存の所属を確認する。
-- 競合があれば、この文全体が失敗し、どの組も登録されない。
with source(name, jan1, jan2) as (values
  ('GT 1030', '0753459203170', '4988755058858'),
  ('RTX 3050', '4988755075435', '0889523045879'),
  ('Kraken Core 240', '0810074846288', '4943508304934'),
  ('Kraken Plus 360', '0810074845359', '4943508305016')
), made as (
  insert into jan_groups(name) select name from source returning id, name
)
insert into jan_group_jans(group_id, jan)
select made.id, member.jan from made
join source on source.name = made.name
cross join lateral (values (source.jan1), (source.jan2)) as member(jan);
