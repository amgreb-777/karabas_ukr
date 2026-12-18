// Витрати, покази й кліки за посиланням по рекламних кабінетах Meta по днях (тільки читання).
// Кабінети — активні з таблиці ad_accounts (сторінка «Налаштування»), у їхньому порядку.
// Тіло запиту:
//   {}                      — дані за вчора (плитка «Зараз у показі»);
//   { "month": "2026-12" }  — по днях за місяць (графік «Витрати по днях»);
//   { "year": "2026" }      — по днях за рік (графік у режимі «рік», групується по місяцях на клієнті);
//   "force": true           — оновити з Meta без кешу.
// Дні — за часовим поясом кабінету. Результат кешується в account_spend на 30 хв
// (завершені місяці — без повторних запитів, якщо їх уже оновили після закінчення місяця).
// Викликати може будь-який учасник. Токен Meta (ads_read) — у секреті META_ACCESS_TOKEN.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const GRAPH = `https://graph.facebook.com/${Deno.env.get('META_API_VERSION') ?? 'v26.0'}`
/** Активні кабінети з налаштувань робочого простору (сторінка «Налаштування» → таблиця ad_accounts). */
// deno-lint-ignore no-explicit-any
async function activeAccounts(admin: any): Promise<string[]> {
  const { data, error } = await admin.from('ad_accounts').select('id').eq('active', true).order('position').order('id')
  if (error) throw new Error('Не вдалося прочитати кабінети з налаштувань: ' + error.message)
  return (data ?? []).map((a: { id: string }) => a.id)
}
const TZ = 'Europe/Kyiv'
const CACHE_MS = 30 * 60_000
const KEEP_MONTHS = 37 // Meta віддає статистику лише за останні 37 місяців

class MetaError extends Error {}

async function get(url: string) {
  const res = await fetch(url)
  const body = await res.json()
  if (!res.ok) {
    if (body?.error?.code === 190) throw new MetaError('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
    throw new MetaError(body?.error?.message ?? `HTTP ${res.status}`)
  }
  return body
}

/** Дата (YYYY-MM-DD) у часовому поясі із зсувом на days днів. */
function dayIn(tz: string, days = 0) {
  const d = new Date(Date.now() + days * 86400_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}
function addDays(iso: string, days: number) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400_000).toISOString().slice(0, 10)
}
/** Найраніший день, за який Meta ще віддає статистику. */
function floorDay(today: string) {
  const d = new Date(today + 'T00:00:00Z')
  d.setUTCMonth(d.getUTCMonth() - KEEP_MONTHS)
  return addDays(d.toISOString().slice(0, 10), 1)
}
/** Межа даних робочого простору (workspace_config.data_from, напр. "2026-01-01"): старіше не віддаємо нікому. */
// deno-lint-ignore no-explicit-any
async function dataFrom(admin: any): Promise<string> {
  const { data } = await admin.from('workspace_config').select('value').eq('key', 'data_from').maybeSingle()
  return typeof data?.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.value) ? data.value : ''
}
function monthEnd(month: string) {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

type Row = { account_id: string; day: string; account_name: string | null; currency: string | null; spend: number; impressions: number; link_clicks: number; synced_at: string }

/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: authData } = await admin.auth.getUser(jwt)
  const caller = authData?.user
  if (!caller) return json({ error: 'Потрібно увійти' }, 401)
  const { data: me } = await admin.from('workspace_members').select('role, access_years, access_launches').eq('user_id', caller.id).maybeSingle()
  if (!me) return json({ error: 'Немає доступу до робочого простору' }, 403)

  const { force, month, year, check } = await req.json().catch(() => ({}))
  // Загальні суми кабінетів обмеженим учасникам не віддаємо (як і правила доступу бази)
  if (check === undefined && limited(me)) return json({ ok: true, cached: true, rows: [] })

  // Перевірка кабінету зі сторінки «Налаштування»: чи бачить його токен, назва, валюта, бізнес
  if (check !== undefined) {
    if (me.role !== 'owner') return json({ error: 'Лише власник може змінювати кабінети' }, 403)
    if (typeof check !== 'string' || !/^\d{5,20}$/.test(check)) return json({ ok: false, error: 'ID кабінету — лише цифри, без «act_»' })
    const token = Deno.env.get('META_ACCESS_TOKEN')
    if (!token) return json({ ok: false, error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' })
    try {
      const acc = await get(`${GRAPH}/act_${check}?${new URLSearchParams({ fields: 'name,currency,account_status,business{id,name}', access_token: token })}`)
      return json({ ok: true, account: { id: check, name: acc.name ?? '', currency: acc.currency ?? null, status: acc.account_status ?? null, business_id: acc.business?.id ?? null, business_name: acc.business?.name ?? null } })
    } catch (e) {
      return json({ ok: false, error: (e as Error).message })
    }
  }

  let ACCOUNTS: string[]
  try {
    ACCOUNTS = await activeAccounts(admin)
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
  if (!ACCOUNTS.length) return json({ ok: false, error: 'Не додано жодного рекламного кабінету — додайте його в «Налаштуваннях»', rows: [] })
  const today = dayIn(TZ)
  const range = month !== undefined || year !== undefined
  let since: string, until: string
  if (month !== undefined) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Невірний місяць' }, 400)
    since = `${month}-01`
    until = monthEnd(month)
  } else if (year !== undefined) {
    if (typeof year !== 'string' || !/^\d{4}$/.test(year)) return json({ error: 'Невірний рік' }, 400)
    since = `${year}-01-01`
    until = `${year}-12-31`
  } else {
    since = until = dayIn(TZ, -1)
  }
  if (until > today) until = today
  if (since < floorDay(today)) since = floorDay(today)
  const dataStart = await dataFrom(admin)
  if (since < dataStart) since = dataStart
  if (since > until) return json({ ok: true, cached: true, rows: [] })

  // Кеш: свіжий (30 хв) або завершений місяць, оновлений щонайменше через 3 дні після його кінця
  if (!force) {
    const { data: cached } = await admin.from('account_spend').select('*').in('account_id', ACCOUNTS).gte('day', since).lte('day', until).order('day')
    const rows = (cached ?? []) as Row[]
    // Повнота: за вчора — є рядок по кожному кабінету; за місяць — є кожен день діапазону
    // (хоча б в одному кабінеті; інакше кеш дня з плитки «вчора» видавався б за весь місяць)
    const complete = !range
      ? new Set(rows.map(r => r.account_id)).size === ACCOUNTS.length
      : new Set(rows.map(r => r.day)).size === (Date.parse(until) - Date.parse(since)) / 86400_000 + 1
    const fresh = rows.every(r => Date.now() - Date.parse(r.synced_at) < CACHE_MS)
    const settled = range && rows.every(r => r.synced_at.slice(0, 10) > addDays(until, 3))
    if (complete && (fresh || settled)) return json({ ok: true, cached: true, rows })
  }

  const token = Deno.env.get('META_ACCESS_TOKEN')
  if (!token) return json({ error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' }, 500)

  try {
    const now = new Date().toISOString()
    const perAccount = await Promise.all(
      ACCOUNTS.map(async id => {
        const acc = await get(`${GRAPH}/act_${id}?${new URLSearchParams({ fields: 'name,currency', access_token: token })}`)
        // Валюта кабінету — з Meta (від неї залежить перерахунок сум у застосунку)
        if (acc.currency) await admin.from('ad_accounts').update({ currency: acc.currency, updated_at: now }).eq('id', id).neq('currency', acc.currency)
        const out: Row[] = []
        let next: string | null = `${GRAPH}/act_${id}/insights?${new URLSearchParams({
          level: 'account',
          fields: 'spend,impressions,inline_link_clicks',
          time_range: JSON.stringify({ since, until }),
          time_increment: '1',
          limit: '100',
          access_token: token,
        })}`
        while (next) {
          const body = await get(next)
          for (const d of body.data ?? []) {
            out.push({
              account_id: id,
              day: d.date_start,
              account_name: acc.name ?? null,
              currency: acc.currency ?? null,
              spend: Math.round(Number(d.spend ?? 0) * 100) / 100,
              impressions: Number(d.impressions ?? 0),
              link_clicks: Number(d.inline_link_clicks ?? 0),
              synced_at: now,
            })
          }
          next = body.paging?.next ?? null
        }
        // День без показів Meta не повертає — зберігаємо нуль для «вчора», щоб плитка не брала старі дані
        if (!range && !out.length) out.push({ account_id: id, day: since, account_name: acc.name ?? null, currency: acc.currency ?? null, spend: 0, impressions: 0, link_clicks: 0, synced_at: now })
        return out
      }),
    )
    const rows = perAccount.flat()
    if (rows.length) {
      const { error } = await admin.from('account_spend').upsert(rows)
      if (error) throw new Error(error.message)
    }
    return json({ ok: true, cached: false, rows })
  } catch (e) {
    const msg = (e as Error).message
    return json(e instanceof MetaError ? { ok: false, error: msg } : { error: msg }, e instanceof MetaError ? 200 : 500)
  }
})
