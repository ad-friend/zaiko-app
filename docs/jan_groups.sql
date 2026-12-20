-- 未適用の設計案。既存の表は変更しない。
create table jan_groups (
  id uuid primary key default gen_random_uuid(),
  name text,
  created_at timestamptz not null default now(),
  active boolean not null default true
);

create table jan_group_jans (
  id bigint generated always as identity primary key,
  group_id uuid not null references jan_groups(id),
  jan text not null check (jan ~ '^[0-9]{13}$'),
  added_at timestamptz not null default now(),
  removed_at timestamptz,
  check (removed_at is null or removed_at >= added_at)
);
-- 外した記録は残しつつ、現在所属するまとまりは JAN ごとに一つ。
create unique index jan_group_jans_current_jan on jan_group_jans(jan) where removed_at is null;
create index jan_group_jans_current_group on jan_group_jans(group_id) where removed_at is null;

-- 管理操作は同一トランザクションで実行する。
create or replace function manage_jan_group(p_action text, p_group_id uuid, p_jans text[])
returns uuid language plpgsql as $$
declare g uuid; n integer;
begin
  if p_jans is null or exists(select 1 from unnest(p_jans) x where x is null or x !~ '^[0-9]{13}$') then
    raise exception 'JAN は13桁の数字で指定してください';
  end if;
  if p_action = 'create' then
    if cardinality(p_jans) < 2 or (select count(distinct x) from unnest(p_jans) x) <> cardinality(p_jans) then
      raise exception '異なる JAN を2つ以上指定してください';
    end if;
    insert into jan_groups default values returning id into g;
    insert into jan_group_jans(group_id,jan) select g,x from unnest(p_jans) x;
  elsif p_action = 'add' then
    if cardinality(p_jans) <> 1 then raise exception 'JAN を1つ指定してください'; end if;
    select id into g from jan_groups where id=p_group_id and active for update;
    if g is null then raise exception 'まとまりが見つかりません'; end if;
    insert into jan_group_jans(group_id,jan) values(g,p_jans[1]);
  elsif p_action = 'remove' then
    if cardinality(p_jans) <> 1 then raise exception 'JAN を1つ指定してください'; end if;
    select id into g from jan_groups where id=p_group_id and active for update;
    if g is null then raise exception 'まとまりが見つかりません'; end if;
    update jan_group_jans set removed_at=now() where group_id=g and jan=p_jans[1] and removed_at is null;
    if not found then raise exception 'JAN が見つかりません'; end if;
    select count(*) into n from jan_group_jans where group_id=g and removed_at is null;
    if n < 2 then
      update jan_group_jans set removed_at=now() where group_id=g and removed_at is null;
      update jan_groups set active=false where id=g;
    end if;
  else raise exception '不明な操作です'; end if;
  return g;
end $$;
