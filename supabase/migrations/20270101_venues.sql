-- Загальна база місць проведення подій (вивантаження Karabas: ObjectId, назва, місто, країна, місткість залу)
-- і місце проведення та місткість залу в кожному запуску.

create table if not exists public.venues (
  id bigint primary key,                 -- ObjectId місця в Karabas
  name text not null,
  city text not null,
  country text,
  capacity integer check (capacity is null or capacity > 0),
  updated_at timestamptz not null default now()
);
comment on table public.venues is 'Місця проведення подій: назва, місто, країна, місткість залу (з вивантаження Karabas)';

create index if not exists venues_city_name on public.venues (lower(city), lower(name));

alter table public.venues enable row level security;
drop policy if exists "members read venues" on public.venues;
create policy "members read venues" on public.venues for select to authenticated using ((select private.is_member()));
drop policy if exists "owner writes venues" on public.venues;
create policy "owner writes venues" on public.venues for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));

-- Місце проведення в запуску: назва (як на сторінці події), зв'язок з базою місць і місткість залу.
-- venue_source: 'site' — зі сторінки події на karabas.com, 'manual' — вписано вручну (синхронізація не перезаписує).
alter table public.launches
  add column if not exists venue text,
  add column if not exists venue_id bigint references public.venues(id) on delete set null,
  add column if not exists venue_source text check (venue_source is null or venue_source in ('site', 'manual')),
  add column if not exists hall_capacity integer check (hall_capacity is null or hall_capacity > 0);

create index if not exists launches_venue_id on public.launches (venue_id);

-- Щоденне оновлення місць проведення майбутніх запусків зі сторінок karabas.com (функція event-venues)
select cron.schedule('event-venues-daily', '11 7 * * *', $$ select private.call_fn('event-venues') $$);
