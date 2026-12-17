-- Розділ «Витрати на роботу сайту» прибрано: щоденне оновлення, таблиця й налаштування
do $$ begin
  if exists (select 1 from cron.job where jobname = 'site-costs-daily') then perform cron.unschedule('site-costs-daily'); end if;
end $$;
drop table if exists public.site_costs;
delete from public.workspace_config where key in ('site_costs', 'site_costs_status');
