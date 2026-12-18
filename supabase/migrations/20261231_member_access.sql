-- Доступ окремих учасників: власник може обмежити, які запуски бачить людина з команди —
-- за роками запуску та/або за переліком номерів (як у колонці «№»: 12, 45, Т7).
-- Обидва поля порожні — повний доступ. Власник бачить усе завжди.
-- Якщо задано і роки, і номери — видно запуски, що підходять під будь-яку з умов.
-- Обмеження діє в правилах доступу бази (RLS): на запуски, їхню статистику, оголошення,
-- продажі, звіти й витрати груп. Витрати кабінетів (загальні суми) обмеженим учасникам не видно.
-- Разом з цим — межа даних workspace_config.data_from (EU: з 2026 року; без ключа межі немає).

alter table public.workspace_members
  add column if not exists access_years smallint[],
  add column if not exists access_launches text[];

comment on column public.workspace_members.access_years is 'Роки запуску, доступні учаснику; порожньо разом з access_launches — повний доступ';
comment on column public.workspace_members.access_launches is 'Номери запусків, доступні учаснику (як у колонці «№»: 12, Т7)';

create or replace function private.data_from()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (value #>> '{}')::date from public.workspace_config where key = 'data_from'),
    '-infinity'::date
  )
$$;

-- Повний доступ: власник або учасник без обмежень
create or replace function private.full_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select m.role = 'owner'
        or (coalesce(cardinality(m.access_years), 0) = 0 and coalesce(cardinality(m.access_launches), 0) = 0)
    from public.workspace_members m where m.user_id = (select auth.uid())
  ), false)
$$;

create or replace function private.my_access_years()
returns int[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select m.access_years::int[] from public.workspace_members m where m.user_id = (select auth.uid())), '{}'::int[])
$$;

create or replace function private.my_access_launches()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select m.access_launches from public.workspace_members m where m.user_id = (select auth.uid())), '{}'::text[])
$$;

revoke all on function private.data_from() from public;
revoke all on function private.full_access() from public;
revoke all on function private.my_access_years() from public;
revoke all on function private.my_access_launches() from public;
grant execute on function private.data_from() to authenticated;
grant execute on function private.full_access() to authenticated;
grant execute on function private.my_access_years() to authenticated;
grant execute on function private.my_access_launches() to authenticated;

-- Запуски. Рік запуску — як на сайті: за датою старту РК, а поки її немає — рік рядка.
-- Номер — як у колонці «№»: рядки таблиці teatr.org мають префікс «Т».
-- (Вираз повторено в кожному правилі: підзапити (select …) рахуються один раз на запит.)
drop policy if exists "members read launches" on public.launches;
create policy "members read launches" on public.launches for select to authenticated
  using ((select private.is_member())
         and coalesce(start_date, make_date(year::int, 1, 1), 'infinity'::date) >= (select private.data_from())
         and ((select private.full_access())
              or coalesce(extract(year from start_date)::int, year::int) = any ((select private.my_access_years())::int[])
              or (case when source = 'sheet_teatr' then 'Т' else '' end) || row_no = any ((select private.my_access_launches())::text[])));

drop policy if exists "editors insert launches" on public.launches;
create policy "editors insert launches" on public.launches for insert to authenticated
  with check ((select private.can_edit())
              and ((select private.full_access())
                   or coalesce(extract(year from start_date)::int, year::int) = any ((select private.my_access_years())::int[])
                   or (case when source = 'sheet_teatr' then 'Т' else '' end) || row_no = any ((select private.my_access_launches())::text[])));

drop policy if exists "editors update launches" on public.launches;
create policy "editors update launches" on public.launches for update to authenticated
  using ((select private.can_edit())
         and ((select private.full_access())
              or coalesce(extract(year from start_date)::int, year::int) = any ((select private.my_access_years())::int[])
              or (case when source = 'sheet_teatr' then 'Т' else '' end) || row_no = any ((select private.my_access_launches())::text[])))
  with check ((select private.can_edit())
              and ((select private.full_access())
                   or coalesce(extract(year from start_date)::int, year::int) = any ((select private.my_access_years())::int[])
                   or (case when source = 'sheet_teatr' then 'Т' else '' end) || row_no = any ((select private.my_access_launches())::text[])));

drop policy if exists "editors delete launches" on public.launches;
create policy "editors delete launches" on public.launches for delete to authenticated
  using ((select private.can_edit())
         and ((select private.full_access())
              or coalesce(extract(year from start_date)::int, year::int) = any ((select private.my_access_years())::int[])
              or (case when source = 'sheet_teatr' then 'Т' else '' end) || row_no = any ((select private.my_access_launches())::text[])));

-- Дані запуску видно, лише коли видно сам запуск (підзапит іде через правило читання запусків)
drop policy if exists "members read daily stats" on public.launch_daily_stats;
create policy "members read daily stats" on public.launch_daily_stats for select to authenticated
  using ((select private.is_member()) and day >= (select private.data_from())
         and launch_id in (select l.id from public.launches l));

drop policy if exists "members read launch stats" on public.launch_stats;
create policy "members read launch stats" on public.launch_stats for select to authenticated
  using ((select private.is_member()) and launch_id in (select l.id from public.launches l));

drop policy if exists "members read launch ads" on public.launch_ads;
create policy "members read launch ads" on public.launch_ads for select to authenticated
  using ((select private.is_member()) and launch_id in (select l.id from public.launches l));

drop policy if exists "members read ticket snapshots" on public.launch_ticket_snapshots;
create policy "members read ticket snapshots" on public.launch_ticket_snapshots for select to authenticated
  using ((select private.is_member()) and launch_id in (select l.id from public.launches l));

drop policy if exists "members read reports" on public.launch_reports;
create policy "members read reports" on public.launch_reports for select to authenticated
  using ((select private.is_member()) and launch_id in (select l.id from public.launches l));

drop policy if exists "editors insert reports" on public.launch_reports;
create policy "editors insert reports" on public.launch_reports for insert to authenticated
  with check ((select private.can_edit()) and launch_id in (select l.id from public.launches l));

drop policy if exists "editors update reports" on public.launch_reports;
create policy "editors update reports" on public.launch_reports for update to authenticated
  using ((select private.can_edit()) and launch_id in (select l.id from public.launches l))
  with check ((select private.can_edit()) and launch_id in (select l.id from public.launches l));

drop policy if exists "editors delete reports" on public.launch_reports;
create policy "editors delete reports" on public.launch_reports for delete to authenticated
  using ((select private.can_edit()) and launch_id in (select l.id from public.launches l));

-- Витрати груп оголошень — лише груп видимих запусків; витрати кабінетів — лише з повним доступом
drop policy if exists "members read adset spend" on public.adset_spend;
create policy "members read adset spend" on public.adset_spend for select to authenticated
  using ((select private.is_member()) and day >= (select private.data_from())
         and ((select private.full_access())
              or adset_id in (select btrim(l.adset_id) from public.launches l where l.adset_id is not null)));

drop policy if exists "members read account spend" on public.account_spend;
create policy "members read account spend" on public.account_spend for select to authenticated
  using ((select private.is_member()) and day >= (select private.data_from()) and (select private.full_access()));

-- Старе правило-помічник межі даних більше не потрібне
drop function if exists private.launch_visible(bigint);

-- Журнал: зміна доступу учасника
create or replace function private.log_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare uid uuid := auth.uid();
begin
  if uid is null then return null; end if; -- створення/видалення пише edge-функція admin-users
  if new.role is distinct from old.role then
    insert into public.activity_log(user_id, actor_email, action, details)
    values (uid, private.actor_email(uid), 'member.role',
            jsonb_build_object('email', new.email, 'member_id', new.user_id, 'from', old.role, 'to', new.role));
  end if;
  if new.access_years is distinct from old.access_years or new.access_launches is distinct from old.access_launches then
    insert into public.activity_log(user_id, actor_email, action, details)
    values (uid, private.actor_email(uid), 'member.access',
            jsonb_build_object('email', new.email, 'member_id', new.user_id,
                               'years', coalesce(to_jsonb(new.access_years), '[]'::jsonb),
                               'launches', coalesce(to_jsonb(new.access_launches), '[]'::jsonb)));
  end if;
  return null;
end $function$;
