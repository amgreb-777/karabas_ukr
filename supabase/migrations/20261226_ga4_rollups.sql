-- Зведені (агреговані по днях) копії найбільших таблиць GA4 для сторінки «Аналітика».
-- Сирі таблиці ga4_* наповнює функція ga4-sync; їх ми лише читаємо. Тут — власні компактні зведення:
--   ga4_roll_traffic  — трафік без розрізу кампаній (у ~5 разів менше рядків),
--   ga4_roll_campaign — трафік по кампаніях з ознакою «з реклами Meta»,
--   ga4_roll_items    — події/квитки, згруповані за назвою (без item_id/варіанта).
-- Оновлює private.ga4_roll_refresh(): перераховує лише дні, які синхронізація змінила від минулого запуску.
create table if not exists public.ga4_roll_traffic (
  property_id text not null, date date not null, channel_group text not null, source text not null, medium text not null,
  sessions bigint not null default 0, users bigint not null default 0, new_users bigint not null default 0,
  engaged_sessions bigint not null default 0, engagement_sec bigint not null default 0,
  purchases bigint not null default 0, items bigint not null default 0, revenue numeric not null default 0,
  primary key (property_id, date, channel_group, source, medium)
);
create table if not exists public.ga4_roll_campaign (
  property_id text not null, date date not null, campaign text not null, is_meta boolean not null,
  sessions bigint not null default 0, engaged_sessions bigint not null default 0,
  purchases bigint not null default 0, revenue numeric not null default 0,
  primary key (property_id, date, campaign, is_meta)
);
create table if not exists public.ga4_roll_items (
  property_id text not null, date date not null, item_name text not null, item_brand text,
  views bigint not null default 0, tickets bigint not null default 0, revenue numeric not null default 0,
  primary key (property_id, date, item_name)
);
create table if not exists private.ga4_roll_state (name text primary key, synced_upto timestamptz);

do $$
declare t text;
begin
  foreach t in array array['ga4_roll_traffic', 'ga4_roll_campaign', 'ga4_roll_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "members read" on public.%I', t);
    execute format('create policy "members read" on public.%I for select to authenticated using ((select private.is_member()))', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Ознака трафіку з реклами Meta: utm_source target/fb/ig/an/th/meta або канал Paid Social
create or replace function private.ga4_is_meta(p_source text, p_channel text) returns boolean
language sql immutable as $$
  select lower(p_source) in ('target', 'fb', 'ig', 'an', 'th', 'meta', 'facebook', 'instagram') or p_channel = 'Paid Social'
$$;

create or replace function private.ga4_roll_refresh() returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  w timestamptz; mx timestamptz; n_t int := 0; n_i int := 0;
begin
  -- трафік (дві зведені таблиці з одного джерела)
  select synced_upto into w from private.ga4_roll_state where name = 'traffic';
  select max(synced_at) into mx from ga4_traffic_daily;
  if mx is not null and (w is null or mx > w) then
    create temp table _d on commit drop as
      select distinct property_id, date from ga4_traffic_daily where w is null or synced_at > w - interval '10 minutes';
    analyze _d;
    delete from ga4_roll_traffic r using _d where r.property_id = _d.property_id and r.date = _d.date;
    delete from ga4_roll_campaign r using _d where r.property_id = _d.property_id and r.date = _d.date;
    insert into ga4_roll_traffic
      select t.property_id, t.date, t.channel_group, t.source, t.medium, sum(sessions), sum(users), sum(new_users),
        sum(engaged_sessions), sum(engagement_sec), sum(purchases), sum(items), sum(revenue)
      from ga4_traffic_daily t where (t.property_id, t.date) in (select property_id, date from _d) group by 1, 2, 3, 4, 5;
    insert into ga4_roll_campaign
      select t.property_id, t.date, t.campaign, private.ga4_is_meta(t.source, t.channel_group),
        sum(sessions), sum(engaged_sessions), sum(purchases), sum(revenue)
      from ga4_traffic_daily t where (t.property_id, t.date) in (select property_id, date from _d) group by 1, 2, 3, 4;
    get diagnostics n_t = row_count;
    insert into private.ga4_roll_state values ('traffic', mx) on conflict (name) do update set synced_upto = excluded.synced_upto;
    drop table _d;
  end if;

  -- події (квитки)
  select synced_upto into w from private.ga4_roll_state where name = 'items';
  select max(synced_at) into mx from ga4_items_daily;
  if mx is not null and (w is null or mx > w) then
    create temp table _d on commit drop as
      select distinct property_id, date from ga4_items_daily where w is null or synced_at > w - interval '10 minutes';
    analyze _d;
    delete from ga4_roll_items r using _d where r.property_id = _d.property_id and r.date = _d.date;
    insert into ga4_roll_items
      select i.property_id, i.date, i.item_name, max(item_brand), sum(views), sum(tickets), sum(revenue)
      from ga4_items_daily i where (i.property_id, i.date) in (select property_id, date from _d) group by 1, 2, 3;
    get diagnostics n_i = row_count;
    insert into private.ga4_roll_state values ('items', mx) on conflict (name) do update set synced_upto = excluded.synced_upto;
    drop table _d;
  end if;
  return jsonb_build_object('campaign_rows', n_t, 'item_rows', n_i);
end $$;
revoke all on function private.ga4_roll_refresh() from public, anon, authenticated;

select private.ga4_roll_refresh();

-- Оновлення кожні 20 хвилин (synced_at відсікає незмінені дні, тож холості запуски дешеві)
select cron.unschedule(jobid) from cron.job where jobname = 'ga4-roll-refresh';
-- ліміт часу запиту ставимо в самій команді: атрибут функції не діє на вже запущений запит
select cron.schedule('ga4-roll-refresh', '*/20 * * * *', $c$set statement_timeout = '10min'; select private.ga4_roll_refresh()$c$);
