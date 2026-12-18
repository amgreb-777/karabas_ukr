// Час подій для майбутніх запусків.
//  • teatr.org — графа «Час події» (H) таблиці «запуски teatr.org», час у назві, інакше — сторінка події на karabas.com;
//  • основна таблиця — сторінка події на karabas.com (заголовок «… 2026-12-18 19:00 (…)», schema.org з поправкою),
//    запасний варіант — час сеансів зі звіту продажів (tickets_detail.sessions).
//    Сторінка події — це рекламований сеанс: її час НЕ доповнюється іншими сеансами дня зі звіту продажів.
// Пише launches.event_time («19:00» або «15:30, 18:00») і event_time_source. Викликати можуть власник і редактори.
// Тіло: {} | { "dry_run": true } | { "all": true } — перезаписати й уже заповнений час (крім ручного).
// Щодня о 9:01 за Києвом (після синхронізації з таблицями) pg_cron викликає функцію з x-cron-token і { "cron": true }.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const TEATR_CSV = 'https://docs.google.com/spreadsheets/d/1QE9nhxw9qzhxIL-qoq6gaGj21SOEyGgLr1ZVGMqQHCU/export?format=csv&gid=0'
const CONCURRENCY = 8

type Row = {
  id: number; row_no: number; source: string; event_name: string | null; event_date: string; event_url: string | null
  event_time: string | null; event_time_source: string | null
  tickets_detail: { sessions?: { date?: string; time?: string | null }[] } | null
}

function parseCsv(t: string): string[][] {
  const out: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++ } else q = false }
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++
      row.push(cell); out.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell || row.length) { row.push(cell); out.push(row) }
  return out
}

/** «19:00», «19.00», «19-00», «о 19:00» → «19:00»; кілька — через кому, по зростанню. */
export function times(s: string | null | undefined): string | null {
  if (!s) return null
  const found = new Set<string>()
  for (const m of s.matchAll(/(?<![\d.:])([01]?\d|2[0-3])[:.\-]([0-5]\d)(?![\d.:])/g)) found.add(m[1].padStart(2, '0') + ':' + m[2])
  return found.size ? [...found].sort().join(', ') : null
}

const dmy = (iso: string) => { const [y, m, d] = iso.split('-'); return { y, m, d } }

/** Час події з HTML сторінки karabas.com для конкретної дати.
 *  Надійне джерело — заголовок/опис сторінки: «Назва 2026-12-18 19:00 (Зал, InStock)» — це місцевий час.
 *  У schema.org startDate місцевий час записано як UTC і додано зсув («21:00+02:00» замість «19:00»),
 *  тому з нього беремо лише з поправкою: години − зсув. */
function timesFromPage(html: string, date: string): { time: string | null; how: string } {
  const found = new Set<string>()
  const plain = html.replace(/&nbsp;|&#160;/g, ' ')
  // 1) «2026-12-18 19:00 (» у <title>, og:title, описі
  for (const m of plain.matchAll(/(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) \(/g)) if (m[1] === date) found.add(`${m[2]}:${m[3]}`)
  if (found.size) return { time: [...found].sort().join(', '), how: 'title' }
  // 2) schema.org startDate з поправкою на зсув
  for (const m of plain.matchAll(/"startDate"\s*:\s*"(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?([+-])(\d{2}):?(\d{2})"/g)) {
    const off = (m[4] === '-' ? -1 : 1) * (+m[5] * 60 + +m[6])
    const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) - off * 60_000
    const local = new Date(t).toISOString()
    if (local.slice(0, 10) === date) found.add(local.slice(11, 16))
  }
  if (found.size) return { time: [...found].sort().join(', '), how: 'ld+json' }
  // 3) «18.12.2026 19:00» / «18.12 19:00» у тексті
  const { y, m, d } = dmy(date)
  const text = plain.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  const re = new RegExp(`(?<!\\d)0?${+d}\\.${m}(?:\\.(?:${y}|${y.slice(2)}))?[^\\d]{0,40}?(\\d{1,2}):(\\d{2})(?!\\d)`, 'g')
  for (const x of text.matchAll(re)) if (+x[1] < 24) found.add(x[1].padStart(2, '0') + ':' + x[2])
  return found.size ? { time: [...found].sort().join(', '), how: 'text' } : { time: null, how: 'none' }
}

function snippet(html: string, date: string) {
  const { m, d } = dmy(date)
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  const i = text.search(new RegExp(`(?<!\\d)0?${+d}[.\\s/]${m}`))
  const ld = html.match(/"startDate"[^,}]{0,60}/g)?.slice(0, 3)
  return { ld, text: i >= 0 ? text.slice(Math.max(0, i - 80), i + 160) : text.slice(0, 200) }
}

/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const started = Date.now()
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const body = await req.json().catch(() => ({}))
  // Щоденний запуск з pg_cron: перевіряємо токен і годину (cron стартує о 06:01 і 07:01 UTC — одна з них 9:01 у Києві)
  const cronToken = req.headers.get('x-cron-token')
  let caller: { id: string; email?: string } | null = null
  let me: { role: string; email: string | null; access_years?: number[] | null; access_launches?: string[] | null } | null = null
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ error: 'Невірний токен' }, 401)
    const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }))
    if (body?.force !== true && hour !== 9) return json({ ok: true, skipped: true, reason: `у Києві ${hour}:00, оновлення о 9:01` })
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    caller = authData?.user ?? null
    if (!caller) return json({ error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role, email, access_years, access_launches').eq('user_id', caller.id).maybeSingle()
    me = m
    if (me?.role !== 'owner' && me?.role !== 'editor') return json({ error: 'Оновлювати час подій можуть власник і редактори' }, 403)
    if (limited(me)) return json({ error: 'Учасники з обмеженим доступом до запусків не можуть оновлювати дані всього простору' }, 403)
  }

  const dry = body?.dry_run === true
  const all = body?.all === true
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })

  const { data, error } = await admin.from('launches')
    .select('id, row_no, source, event_name, event_date, event_url, event_time, event_time_source, tickets_detail')
    .gte('event_date', today).order('event_date').limit(2000)
  if (error) return json({ error: error.message }, 500)
  const rows = (data ?? []) as Row[]
  const todo = rows.filter(r => r.event_time_source !== 'manual' && (all || !r.event_time))

  const patches = new Map<number, { event_time: string; event_time_source: string }>()
  const misses: Record<string, unknown>[] = []

  // teatr.org — спершу графа «Час події» таблиці, далі час у назві («… 15:00», «/ 16:00»), далі сторінка події
  const teatr = todo.filter(r => r.source === 'sheet_teatr')
  const needPage: Row[] = todo.filter(r => r.source !== 'sheet_teatr')
  let teatrErr: string | null = null
  if (teatr.length) {
    const byNo = new Map<number, string>()
    try {
      const res = await fetch(TEATR_CSV, { redirect: 'follow', signal: AbortSignal.timeout(40_000) })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/csv')) throw new Error('немає доступу до таблиці')
      for (const r of parseCsv(await res.text()).slice(1)) if (/^\d+$/.test((r[0] ?? '').trim())) byNo.set(Number(r[0]), r[7] ?? '')
    } catch (e) { teatrErr = (e as Error).message }
    for (const r of teatr) {
      const t = times(byNo.get(r.row_no)) ?? times(r.event_name?.match(/(?:\/\s*)?(\d{1,2}[:.]\d{2})\s*$/)?.[1])
      if (t) patches.set(r.id, { event_time: t, event_time_source: 'sheet' })
      else needPage.push(r)
    }
  }

  // Сторінки karabas.com (одна сторінка може бути в кількох запусках)
  // Без параметрів, зі злитими подвійними слешами в шляху («…/tnmk-novyy-vertep-2//» → «…/tnmk-novyy-vertep-2/») і без /order/ у кінці
  const pageUrl = (u: string) => u.trim().replace(/[?#].*$/, '').replace(/^(https?:\/\/)(.*)$/i, (_, p: string, rest: string) => p + rest.replace(/\/{2,}/g, '/')).replace(/\/order\/?$/, '/')
  const okUrl = (u: string | null): u is string => !!u && /^https:\/\/([a-z0-9-]+\.)?karabas\.(com|co|pl|de|ch|cz|dk|it|es)\//i.test(u.trim())
  const urls = [...new Set(needPage.map(r => r.event_url).filter(okUrl).map(pageUrl))]
  const pages = new Map<string, string | { error: string }>()
  for (let i = 0; i < urls.length; i += CONCURRENCY) {
    await Promise.all(urls.slice(i, i + CONCURRENCY).map(async u => {
      try {
        const res = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Mozilla/5.0 (karabas-launches)', 'Accept-Language': 'uk' } })
        pages.set(u, res.ok ? await res.text() : { error: `HTTP ${res.status}` })
        if (!res.ok) await res.body?.cancel().catch(() => {})
      } catch (e) { pages.set(u, { error: (e as Error).name === 'TimeoutError' ? 'таймаут' : (e as Error).message }) }
    }))
  }
  const how: Record<string, number> = {}
  const check = { same: 0, diff: 0, examples: [] as { no: string; site: string; sales: string }[] }
  for (const r of needPage) {
    const page = okUrl(r.event_url) ? pages.get(pageUrl(r.event_url)) : undefined
    let why = r.event_url ? 'немає часу на сторінці' : 'немає посилання на подію'
    const no = (r.source === 'sheet_teatr' ? 'T' : '') + r.row_no
    if (typeof page === 'string') {
      const p = timesFromPage(page, r.event_date)
      how[p.how] = (how[p.how] ?? 0) + 1
      if (p.time) {
        // Сторінка karabas.com — це рекламований сеанс: беремо лише її час, НЕ додаємо інші сеанси дня зі звіту продажів
        // (за цим часом sync-sales рахує квитки лише рекламованого сеансу). Звірка — тільки для звіту.
        const sales = [...new Set((r.tickets_detail?.sessions ?? []).filter(x => x.date === r.event_date && x.time).map(x => x.time as string))].sort()
        if (sales.length) { if (sales.join(', ') === p.time) check.same++; else { check.diff++; if (check.examples.length < 15) check.examples.push({ no, site: p.time, sales: sales.join(', ') }) } }
        patches.set(r.id, { event_time: p.time, event_time_source: 'site' })
        continue
      }
      if (dry) misses.unshift({ id: r.id, no, url: r.event_url, date: r.event_date, ...snippet(page, r.event_date) })
    } else if (page) why = 'сторінка недоступна: ' + page.error
    // Запасний варіант — сеанси зі звіту продажів на цю дату
    const s = (r.tickets_detail?.sessions ?? []).filter(x => x.date === r.event_date && x.time).map(x => x.time as string)
    const t = s.length ? [...new Set(s)].sort().join(', ') : null
    if (t) patches.set(r.id, { event_time: t, event_time_source: 'sales' })
    else misses.push({ id: r.id, no, name: r.event_name, date: r.event_date, why })
  }

  let updated = 0
  if (!dry) {
    for (const [id, p] of patches) {
      const { error: e } = await admin.from('launches').update(p).eq('id', id)
      if (!e) updated++
    }
  }
  const bySource = [...patches.values()].reduce<Record<string, number>>((a, p) => { a[p.event_time_source] = (a[p.event_time_source] ?? 0) + 1; return a }, {})
  const report = {
    dry_run: dry, upcoming: rows.length, checked: todo.length, found: patches.size, updated, by_source: bySource,
    pages: urls.length, page_errors: [...pages.values()].filter(p => typeof p !== 'string').length, parse: how, vs_sales: check,
    teatr_error: teatrErr, misses: misses.slice(0, dry ? 60 : 30), ms: Date.now() - started,
  }
  if (!dry && updated) {
    await admin.from('activity_log').insert({
      user_id: caller?.id ?? null, actor_email: caller ? me?.email ?? caller.email : 'Автоматично · щодня о 9:00', action: 'event_time.sync',
      details: { ...(cronToken ? { mode: 'cron' } : {}), found: patches.size, updated, by_source: bySource, missing: misses.length },
    })
  }
  return json(report)
})
