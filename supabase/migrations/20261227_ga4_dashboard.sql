-- Сторінка «Аналітика»: зведення даних Google Analytics 4 (таблиці ga4_*) за період.
-- Трафік і події читаються зі зведених таблиць ga4_roll_* (див. 20261226_ga4_rollups.sql) — вони в рази менші за сирі.
-- p_part: overview | launches | content | audience (або all) — сторінка запитує частини паралельно,
-- щоб кожен запит укладався в ліміт часу навіть на «холодному» кеші.
-- Права — як у таблиць (security invoker + RLS «members read ga4 …»): читають лише учасники простору.
-- Суми доходу — у валюті ресурсу GA4 (гривні). Кампанії Meta з utm_campaign «Тип / Місто / дд.мм.рррр / Подія»
-- зіставляються із запусками за тією ж назвою; витрати — з adset_spend за ті самі дні.
drop function if exists public.ga4_dashboard(date, date);
create or replace function public.ga4_dashboard(p_from date, p_to date, p_part text default 'all')
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  len int := p_to - p_from + 1;
  q_from date := p_from - len;
  q_to date := p_from - 1;
  pid text;
  last_day date;
  res jsonb;
begin
  -- Ресурс GA4 простору (із «Налаштувань»); фільтр за ним дає індекси (property_id, date)
  pid := coalesce((select value->>'property_id' from workspace_config where key = 'google_analytics'), (select property_id from ga4_traffic_daily limit 1));
  last_day := (select max(date) from ga4_roll_traffic where property_id = pid);
  with
  t as (select * from ga4_roll_traffic where property_id = pid and date between p_from and p_to),
  tp as (select * from ga4_roll_traffic where property_id = pid and date between q_from and q_to),
  tc as (select * from ga4_roll_campaign where property_id = pid and date between p_from and p_to),
  -- Трафік з реклами Meta: utm_source target/fb/ig/an/th/meta або канал Paid Social
  meta as (
    select * from t
    where lower(source) in ('target', 'fb', 'ig', 'an', 'th', 'meta', 'facebook', 'instagram') or channel_group = 'Paid Social'
  ),
  camp as (
    select campaign,
      lower(regexp_replace(array_to_string((string_to_array(campaign, ' / '))[1:4], ' / '), '\s*[—-]\s*(копия|копія|copy).*$', '', 'i')) as k,
      sum(sessions) s, sum(purchases) p, sum(revenue) r, sum(engaged_sessions) e
    from tc where is_meta and campaign like '%/%/%/%' group by 1
  ),
  lk as (
    select distinct on (k) k, id, adset_id from (
      select id, adset_id,
        lower(concat_ws(' / ', campaign_type, city, to_char(event_date, 'DD.MM.YYYY'), event_name)) k
      from launches where event_date is not null
    ) x order by k, id desc
  ),
  per_launch as (
    select lk.id, lk.adset_id, sum(c.s) s, sum(c.p) p, sum(c.r) r, sum(c.e) e, count(*) camps
    from camp c join lk using (k) group by 1, 2
  ),
  spend as (
    select a.adset_id, sum(a.spend) spend, max(coalesce(acc.currency, 'USD')) currency
    from adset_spend a left join ad_accounts acc on acc.id = a.account_id
    where a.day between p_from and p_to and a.adset_id in (select adset_id from per_launch where adset_id is not null)
    group by 1
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'prev_from', q_from, 'prev_to', q_to,
    'range', jsonb_build_object('min', (select min(date) from ga4_roll_traffic where property_id = pid), 'max', last_day,
      'synced_at', (select max(synced_at) from ga4_traffic_daily where property_id = pid and date = last_day)),
    'totals', case when p_part in ('all', 'overview') then (select jsonb_build_object(
        'sessions', coalesce(sum(sessions), 0), 'users', coalesce(sum(users), 0), 'new_users', coalesce(sum(new_users), 0),
        'engaged', coalesce(sum(engaged_sessions), 0), 'engagement_sec', coalesce(sum(engagement_sec), 0),
        'purchases', coalesce(sum(purchases), 0), 'items', coalesce(sum(items), 0), 'revenue', coalesce(sum(revenue), 0),
        'days', count(distinct date)) from t) end,
    'prev', case when p_part in ('all', 'overview') then (select jsonb_build_object(
        'sessions', coalesce(sum(sessions), 0), 'users', coalesce(sum(users), 0), 'new_users', coalesce(sum(new_users), 0),
        'engaged', coalesce(sum(engaged_sessions), 0), 'engagement_sec', coalesce(sum(engagement_sec), 0),
        'purchases', coalesce(sum(purchases), 0), 'items', coalesce(sum(items), 0), 'revenue', coalesce(sum(revenue), 0),
        'days', count(distinct date)) from tp) end,
    'daily', case when p_part in ('all', 'overview') then coalesce((select jsonb_agg(x order by x.date) from (
        select date, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue from t group by 1) x), '[]') end,
    'channels', case when p_part in ('all', 'overview') then coalesce((select jsonb_agg(x order by x.revenue desc, x.sessions desc) from (
        select channel_group as name, sum(sessions) sessions, sum(engaged_sessions) engaged, sum(purchases) purchases, sum(revenue) revenue
        from t group by 1) x), '[]') end,
    'sources', case when p_part in ('all', 'overview') then coalesce((select jsonb_agg(x order by x.revenue desc, x.sessions desc) from (
        select source || ' / ' || medium as name, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue
        from t group by 1 order by sum(revenue) desc, sum(sessions) desc limit 15) x), '[]') end,
    'campaigns', case when p_part in ('all', 'overview') then coalesce((select jsonb_agg(x order by x.revenue desc, x.sessions desc) from (
        select campaign as name, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue
        from tc where campaign not in ('(organic)', '(direct)', '(referral)', '(not set)', '')
        group by 1 order by sum(revenue) desc, sum(sessions) desc limit 15) x), '[]') end,
    'meta_placements', case when p_part in ('all', 'launches') then coalesce((select jsonb_agg(x order by x.sessions desc) from (
        select lower(source) || ' / ' || lower(medium) as name, sum(sessions) sessions, sum(engaged_sessions) engaged, sum(purchases) purchases, sum(revenue) revenue
        from meta group by 1 order by sum(sessions) desc limit 12) x), '[]') end,
    'meta_totals', case when p_part in ('all', 'launches') then (select jsonb_build_object('sessions', coalesce(sum(sessions), 0), 'purchases', coalesce(sum(purchases), 0),
        'revenue', coalesce(sum(revenue), 0), 'campaigns', (select count(distinct campaign) from tc where is_meta)) from meta) end,
    'meta_matched', case when p_part in ('all', 'launches') then (select jsonb_build_object('campaigns', count(*) filter (where k in (select k from lk)), 'all', count(*),
        'sessions', coalesce(sum(s) filter (where k in (select k from lk)), 0)) from camp) end,
    'launches', case when p_part in ('all', 'launches') then coalesce((select jsonb_agg(x order by x.revenue desc, x.sessions desc) from (
        select pl.id, pl.s sessions, pl.e engaged, pl.p purchases, pl.r revenue, pl.camps,
          sp.spend, sp.currency, l.row_no, l.source, l.event_name, l.city, l.event_date, l.campaign_type
        from per_launch pl join launches l on l.id = pl.id left join spend sp on sp.adset_id = pl.adset_id) x), '[]') end,
    'funnel', case when p_part in ('all', 'audience') then coalesce((select jsonb_object_agg(event_name, c) from (
        select event_name, sum(event_count) c from ga4_funnel_daily where property_id = pid and date between p_from and p_to group by 1) x), '{}') end,
    'devices', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x order by x.sessions desc) from (
        select device as name, sum(sessions) sessions, sum(engaged_sessions) engaged, sum(purchases) purchases, sum(revenue) revenue
        from ga4_device_daily where property_id = pid and date between p_from and p_to group by 1) x), '[]') end,
    'audience', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x order by x.sessions desc) from (
        select new_vs_returning as name, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue
        from ga4_device_daily where property_id = pid and date between p_from and p_to group by 1) x), '[]') end,
    'cities', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x order by x.revenue desc) from (
        select city as name, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue
        from ga4_geo_daily where property_id = pid and date between p_from and p_to group by 1 order by sum(revenue) desc limit 15) x), '[]') end,
    'items', case when p_part in ('all', 'content') then coalesce((select jsonb_agg(x order by x.revenue desc) from (
        select item_name as name, max(item_brand) brand, sum(views) views, sum(tickets) tickets, sum(revenue) revenue
        from ga4_roll_items where property_id = pid and date between p_from and p_to group by 1 order by sum(revenue) desc limit 20) x), '[]') end,
    'landing', case when p_part in ('all', 'content') then coalesce((select jsonb_agg(x order by x.sessions desc) from (
        select page as name, sum(sessions) sessions, sum(engaged_sessions) engaged, sum(purchases) purchases, sum(revenue) revenue
        from ga4_landing_daily where property_id = pid and date between p_from and p_to group by 1 order by sum(sessions) desc limit 15) x), '[]') end,
    'hourly', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x order by x.hour) from (
        select hour::int as hour, sum(sessions) sessions, sum(purchases) purchases, sum(revenue) revenue
        from ga4_hourly where property_id = pid and date between p_from and p_to and hour ~ '^\d+$' group by 1) x), '[]') end,
    'demo', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x) from (
        select age, gender, sum(users) users, sum(purchases) purchases, sum(revenue) revenue
        from ga4_demo_month where property_id = pid and month between to_char(p_from, 'YYYY-MM') and to_char(p_to, 'YYYY-MM') group by 1, 2) x), '[]') end,
    'months', case when p_part in ('all', 'audience') then coalesce((select jsonb_agg(x order by x.month) from (
        select month, sum(users) users, sum(purchasers) purchasers, sum(first_time_purchasers) first_time, sum(purchases) purchases, sum(revenue) revenue
        from ga4_month where property_id = pid and month between to_char(p_from, 'YYYY-MM') and to_char(p_to, 'YYYY-MM') group by 1) x), '[]') end
  ) into res;
  return res;
end;
$$;

revoke all on function public.ga4_dashboard(date, date, text) from public, anon;
grant execute on function public.ga4_dashboard(date, date, text) to authenticated;
