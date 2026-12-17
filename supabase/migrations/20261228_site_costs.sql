-- Витрати на роботу сайту по місяцях (USD): Claude API — токени й вартість з Usage and Cost Analytics API Anthropic
-- (функція site-costs, секрет ANTHROPIC_ADMIN_KEY), абонплати — підписка Claude, Supabase, Vercel — із сум у
-- workspace_config.site_costs. У таблиці — повні суми сервісу; частку цього сайту (share) застосовує інтерфейс.
create table if not exists public.site_costs (
  month date not null check (extract(day from month) = 1),
  service text not null check (service in ('claude_api', 'claude_sub', 'supabase', 'vercel')),
  amount_usd numeric(12, 2) not null default 0,
  tokens jsonb,
  source text not null default 'plan' check (source in ('api', 'plan')),
  synced_at timestamptz not null default now(),
  primary key (month, service)
);
alter table public.site_costs enable row level security;
drop policy if exists site_costs_read on public.site_costs;
create policy site_costs_read on public.site_costs for select to authenticated using ((select private.is_owner()));
-- Запис — лише функцією site-costs (service role)

insert into public.workspace_config (key, value)
values ('site_costs', '{"share": 0.5, "claude_sub": 0, "supabase": 25, "vercel": 0, "start": "2026-12"}'::jsonb)
on conflict (key) do nothing;

-- Щодня о 9:11 за Києвом (взимку 6:11 UTC)
select cron.schedule('site-costs-daily', '11 6 * * *', $$ select private.call_fn('site-costs') $$);
