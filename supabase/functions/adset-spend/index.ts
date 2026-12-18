// Витрати по групах оголошень Meta по днях — для розділу «Тижні × тип бюджету» (тільки читання).
// Тіло запиту: { "month": "2026-12", "force"?: true }.
// Діапазон — повні календарні тижні пн–нд, що перетинають місяць (перший тиждень може захоплювати
// кінець попереднього місяця, останній — початок наступного), але не далі за сьогодні.
// Кеш у adset_spend: 30 хв, а дні, старші за 3 доби, вважаються остаточними.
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
/** Межа даних робочого простору (workspace_config.data_from, напр. "2026-01-01"): старіше не віддаємо нікому. */
// deno-lint-ignore no-explicit-any
async function dataFrom(admin: any): Promise<string> {
  const { data } = await admin.from('workspace_config').select('value').eq('key', 'data_from').maybeSingle()
  return typeof data?.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.value) ? data.value : ''
}
const TZ = 'Europe/Kyiv'
const CACHE_MS = 30 * 60_000
const DAY = 86_400_000

class MetaError extends Error {}

async function get(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(50_000) })
  const body = await res.json()
  if (!res.ok) {
    if (body?.error?.code === 190) throw new MetaError('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
    throw new MetaError(body?.error?.message ?? `HTTP ${res.status}`)
  }
  return body
}

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)
/** День тижня: 0 — понеділок … 6 — неділя. */
const weekday = (iso: string) => (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

type Row = { day: string; adset_id: string; account_id: string; adset_name: string | null; campaign_name: string | null; spend: number; synced_at: string }

/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

/** Групи оголошень запусків, які бачить учасник (від його імені — через правила доступу бази). */
async function visibleAdsets(jwt: string): Promise<Set<string>> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const out = new Set<string>()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('launches').select('adset_id').not('adset_id', 'is', null).order('id').range(from, from + 999)
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as { adset_id: string }[]) if (r.adset_id?.trim()) out.add(r.adset_id.trim())
    if (!data || data.length < 1000) break
  }
  return out
}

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

  const { month, force } = await req.json().catch(() => ({}))
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Невірний місяць' }, 400)
  const [y, m] = month.split('-').map(Number)
  const first = `${month}-01`
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const since = addDays(first, -weekday(first))
  let until = addDays(last, 6 - weekday(last))
  const now = today()
  if (until > now) until = now
  const dataStart = await dataFrom(admin)
  if (since > until || last < dataStart) return json({ ok: true, cached: true, since, until, rows: [] })
  // Обмеженим учасникам — лише групи видимих їм запусків
  const allowed = limited(me) ? await visibleAdsets(jwt) : null
  const keep = (rs: Row[]) => rs.filter(r => r.day >= dataStart && (!allowed || allowed.has(r.adset_id)))

  // Збережене (PostgREST віддає до 1000 рядків за раз)
  async function cached() {
    const out: Row[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from('adset_spend').select('*').in('account_id', ACCOUNTS).gte('day', since).lte('day', until)
        .order('day').order('adset_id').range(from, from + 999)
      if (error) throw new Error(error.message)
      out.push(...(data as Row[]))
      if (!data || data.length < 1000) break
    }
    return out
  }

  let ACCOUNTS: string[] = []
  try {
    ACCOUNTS = await activeAccounts(admin)
    if (!ACCOUNTS.length) return json({ ok: false, error: 'Не додано жодного рекламного кабінету — додайте його в «Налаштуваннях»' })
    if (!force) {
      const rows = await cached()
      const days = (Date.parse(until) - Date.parse(since)) / DAY + 1
      const complete = new Set(rows.map(r => r.day)).size === days
      const fresh = rows.every(r => Date.now() - Date.parse(r.synced_at) < CACHE_MS)
      const settled = rows.every(r => r.synced_at.slice(0, 10) > addDays(until, 3))
      if (complete && (fresh || settled)) return json({ ok: true, cached: true, since, until, rows: keep(rows) })
    }

    const token = Deno.env.get('META_ACCESS_TOKEN')
    if (!token) return json({ error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' }, 500)

    // Запити по тижнях і кабінетах паралельно — так кожна вибірка невелика
    const ranges: [string, string][] = []
    for (let d = since; d <= until; d = addDays(d, 7)) ranges.push([d, addDays(d, 6) < until ? addDays(d, 6) : until])
    const syncedAt = new Date().toISOString()
    const parts = await Promise.all(ACCOUNTS.flatMap(acc => ranges.map(async ([s, u]) => {
      const out: Row[] = []
      let next: string | null = `${GRAPH}/act_${acc}/insights?${new URLSearchParams({
        level: 'adset',
        fields: 'adset_id,adset_name,campaign_name,spend',
        time_range: JSON.stringify({ since: s, until: u }),
        time_increment: '1',
        filtering: JSON.stringify([{ field: 'spend', operator: 'GREATER_THAN', value: 0 }]),
        limit: '500',
        access_token: token,
      })}`
      while (next) {
        const body = await get(next)
        for (const d of body.data ?? []) {
          out.push({
            day: d.date_start, adset_id: String(d.adset_id), account_id: acc,
            adset_name: d.adset_name ?? null, campaign_name: d.campaign_name ?? null,
            spend: Math.round(Number(d.spend ?? 0) * 100) / 100, synced_at: syncedAt,
          })
        }
        next = body.paging?.next ?? null
      }
      return out
    })))
    const rows = parts.flat()
    // Перезаписуємо діапазон цілком: група, витрати якої Meta скоригувала до нуля, не повинна лишитися в кеші
    const { error: delErr } = await admin.from('adset_spend').delete().in('account_id', ACCOUNTS).gte('day', since).lte('day', until)
    if (delErr) throw new Error(delErr.message)
    for (let i = 0; i < rows.length; i += 1000) {
      const { error } = await admin.from('adset_spend').upsert(rows.slice(i, i + 1000))
      if (error) throw new Error(error.message)
    }
    // Попутно запам'ятовуємо кабінет кожної групи — для посилань на Ads Manager і оновлення витрат
    const pairs = [...new Map(rows.map(r => [r.adset_id, { adset_id: r.adset_id, account_id: r.account_id }])).values()]
    for (let i = 0; i < pairs.length; i += 1000) await admin.from('adset_accounts').upsert(pairs.slice(i, i + 1000), { onConflict: 'adset_id', ignoreDuplicates: true })
    return json({ ok: true, cached: false, since, until, rows: keep(rows) })
  } catch (e) {
    const msg = (e as Error).message
    return json(e instanceof MetaError ? { ok: false, error: msg } : { error: msg }, e instanceof MetaError ? 200 : 500)
  }
})
