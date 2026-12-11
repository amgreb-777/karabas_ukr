-- Щоденні задачі без жорстко прописаної адреси бази: адреса функцій, anon-ключ і токен виклику лежать у
-- public.app_settings (functions_url, anon_key, cron_token) і додаються окремо для кожного простору, не в міграції.
-- functions_url — напр. https://<ref>.supabase.co/functions/v1
create or replace function private.call_fn(fn text, timeout_ms int default 170000) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  base text := (select value from public.app_settings where key = 'functions_url');
begin
  if base is null or base = '' then
    raise notice 'app_settings.functions_url не задано — % не викликано', fn;
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/' || fn,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select value from public.app_settings where key = 'anon_key'),
      'x-cron-token', (select value from public.app_settings where key = 'cron_token')
    ),
    body := '{"cron": true}'::jsonb,
    timeout_milliseconds := timeout_ms
  );
end $$;
revoke all on function private.call_fn(text, int) from public, anon, authenticated;

-- Перестворюємо задачі (cron.schedule з тією ж назвою оновлює наявну)
select cron.schedule('sheets-daily-9am-kyiv', '0 6,7 * * *', $$ select private.call_fn('sync-sheets') $$);
select cron.schedule('event-times-daily-9am-kyiv', '1 6,7 * * *', $$ select private.call_fn('event-times') $$);
select cron.schedule('meta-daily-9am-kyiv', '2 6,7 * * *', $$ select private.call_fn('refresh-spend') $$);
select cron.schedule('sales-daily-9am-kyiv', '2 6,7 * * *', $$ select private.call_fn('sync-sales') $$);
select cron.schedule('stats-daily-9am-kyiv', '5 6,7 * * *', $$ select private.call_fn('launch-stats') $$);
select cron.schedule('fx-rates-daily', '7 6,13,14 * * *', $$ select private.call_fn('fx-rates', 120000) $$);
