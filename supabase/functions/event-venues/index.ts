// Місце проведення для майбутніх запусків — зі сторінки події на karabas.com.
//  • Джерело: заголовок сторінки «Назва 2026-12-18 19:00 (Зал, InStock)» для дати запуску,
//    запасне — schema.org Event location.name.
//  • Пише launches.venue (venue_source = 'site'), а якщо зал знайдено в довіднику venues
//    (назва + місто) — ще venue_id і hall_capacity. Ручне місце (venue_source = 'manual') не чіпає.
// Викликати можуть власник і редактори або pg_cron (x-cron-token).
// Тіло: {} | { "dry_run": true } | { "all": true } — перезаписати й уже заповнене місце (крім ручного).
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const CONCURRENCY = 8
type Row = { id: number; row_no: number; source: string; city: string | null; event_date: string; event_url: string | null; venue: string | null; venue_source: string | null }
type Venue = { id: number; name: string; city: string; capacity: number | null }

const decode = (s: string) => s
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;|&#x27;/g, "'")
  .replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/&amp;/g, '&')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
const clean = (s: string) => decode(s).replace(/\s+/g, ' ').trim()

/** Нормалізація для зіставлення: регістр, лапки, апострофи, пунктуація, пробіли. */
export const norm = (s: string) => s.toLowerCase()
  .replace(/[ʼ’'`"«»“”„]/g, '').replace(/ё/g, 'е')
  .replace(/[.,:;!?()\[\]\-–—_/\\]+/g, ' ').replace(/\s+/g, ' ').trim()

const STATUS = /^(InStock|SoldOut|OutOfStock|PreOrder|PreSale|LimitedAvailability|Discontinued|OnlineOnly|InStoreOnly|BackOrder|(?:Event)?(?:Cancelled|Canceled|Rescheduled|Postponed|MovedOnline|Scheduled))$/i

/** Місце проведення з HTML сторінки для дати запуску. */
function venueFromPage(html: string, date: string): { venue: string | null; city: string | null; how: string } {
  const plain = html.replace(/&nbsp;|&#160;/g, ' ')
  // 1) «2026-12-18 19:00 (Зал, InStock)»
  for (const m of plain.matchAll(/(\d{4}-\d{2}-\d{2}) \d{2}:\d{2} \(((?:[^()<>]|\([^()<>]*\)){2,200})\)/g)) {
    if (m[1] !== date) continue
    const parts = m[2].split(',').map(s => s.trim())
    while (parts.length > 1 && STATUS.test(parts[parts.length - 1])) parts.pop()
    const v = clean(parts.join(', '))
    if (v) return { venue: v, city: null, how: 'title' }
  }
  // 2) schema.org: "location":{"@type":"Place","name":"…","address":{…"addressLocality":"…"}}
  const ld = [...plain.matchAll(/"startDate"\s*:\s*"(\d{4}-\d{2}-\d{2})[\s\S]{0,1500}?"location"\s*:\s*\{[\s\S]{0,80}?"name"\s*:\s*"((?:[^"\\]|\\.)+)"([\s\S]{0,400})/g)]
  const pick = ld.find(m => m[1] === date) ?? (ld.length === 1 ? ld[0] : undefined)
  if (pick) {
    const city = pick[3].match(/"addressLocality"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1] ?? null
    let name = pick[2]
    try { name = JSON.parse(`"${name}"`) } catch { /* як є */ }
    return { venue: clean(name), city: city ? clean(city) : null, how: 'ld+json' }
  }
  return { venue: null, city: null, how: 'none' }
}

/** Зал з довідника: точна назва в місті → назва містить / міститься в місті. Серед кількох — найновіший (найбільший id). */
function matchVenue(byCity: Map<string, Venue[]>, venue: string, city: string | null): { v: Venue | null; how: string; options: number } {
  const n = norm(venue)
  const pools: Venue[][] = []
  // Зал іншого міста не підставляємо: без міста — лише точна назва, однозначна по всій базі
  if (city) pools.push(byCity.get(norm(city)) ?? [])
  else pools.push([], [...byCity.values()].flat())
  for (const [pi, pool] of pools.entries()) {
    const scope = pi === 0 ? 'city' : 'any'
    const exact = pool.filter(v => norm(v.name) === n)
    if (exact.length && (pi === 0 || new Set(exact.map(v => norm(v.city))).size === 1))
      return { v: exact.reduce((a, b) => (b.id > a.id ? b : a)), how: `exact:${scope}`, options: exact.length }
    if (pi === 0 && n.length >= 4) {
      const part = pool.filter(v => { const vn = norm(v.name); return vn.length >= 4 && (vn.includes(n) || n.includes(vn)) })
      if (part.length) {
        // найдовша збіжна назва (найконкретніша), далі найновіший
        const best = part.sort((a, b) => norm(b.name).length - norm(a.name).length || b.id - a.id)[0]
        return { v: best, how: 'partial:city', options: part.length }
      }
      // Слова назви з сайту (від 3 літер), що є в назві залу: ≥ 75 % → беремо зал з найбільшою часткою
      const words = (x: string) => x.split(' ').filter(w => w.length >= 3)
      const sw = words(n)
      if (sw.length >= 2) {
        let best: Venue | null = null, score = 0, cnt = 0
        for (const v of pool) {
          const vw = new Set(words(norm(v.name)))
          const sc = sw.filter(w => vw.has(w)).length / sw.length
          if (sc >= 0.75) cnt++
          if (sc >= 0.75 && (sc > score || (sc === score && best && v.id > best.id))) { best = v; score = sc }
        }
        if (best) return { v: best, how: 'words:city', options: cnt }
      }
    }
  }
  return { v: null, how: 'none', options: 0 }
}

const limited = (m: Record<string, unknown> | null) =>
  !!m && m.role !== 'owner' && (((m.access_years as unknown[] | null)?.length ?? 0) > 0 || ((m.access_launches as unknown[] | null)?.length ?? 0) > 0)

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const started = Date.now()
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const body = await req.json().catch(() => ({}))
  const cronToken = req.headers.get('x-cron-token')
  let caller: { id: string; email?: string } | null = null
  let me: Record<string, unknown> | null = null
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ error: 'Невірний токен' }, 401)
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    caller = authData?.user ?? null
    if (!caller) return json({ error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('*').eq('user_id', caller.id).maybeSingle()
    me = m
    if (me?.role !== 'owner' && me?.role !== 'editor') return json({ error: 'Оновлювати місця проведення можуть власник і редактори' }, 403)
    if (limited(me)) return json({ error: 'Учасники з обмеженим доступом до запусків не можуть оновлювати дані всього простору' }, 403)
  }

  const dry = body?.dry_run === true
  const all = body?.all === true
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })

  const [{ data, error }, { data: vData, error: vErr }] = await Promise.all([
    admin.from('launches').select('id, row_no, source, city, event_date, event_url, venue, venue_source')
      .gte('event_date', today).order('event_date').limit(3000),
    (async () => {
      // PostgREST віддає не більше 1000 рядків за запит — читаємо довідник сторінками
      const list: Venue[] = []
      for (let from = 0; ; from += 1000) {
        const { data: d, error: e } = await admin.from('venues').select('id, name, city, capacity').order('id').range(from, from + 999)
        if (e) return { data: null, error: e }
        list.push(...(d as Venue[]))
        if ((d ?? []).length < 1000) return { data: list, error: null }
      }
    })(),
  ])
  if (error || vErr) return json({ error: (error ?? vErr)!.message }, 500)
  const rows = (data ?? []) as Row[]
  const byCity = new Map<string, Venue[]>()
  for (const v of (vData ?? []) as Venue[]) { const k = norm(v.city); byCity.set(k, [...(byCity.get(k) ?? []), v]) }
  const todo = rows.filter(r => r.venue_source !== 'manual' && (all || !r.venue))

  const pageUrl = (u: string) => u.trim().replace(/[?#].*$/, '').replace(/^(https?:\/\/)(.*)$/i, (_, p: string, rest: string) => p + rest.replace(/\/{2,}/g, '/')).replace(/\/order\/?$/, '/')
  const okUrl = (u: string | null): u is string => !!u && /^https:\/\/([a-z0-9-]+\.)?karabas\.(com|co|pl|de|ch|cz|dk|it|es)\//i.test(u.trim())
  const urls = [...new Set(todo.map(r => r.event_url).filter(okUrl).map(pageUrl))]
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

  type Patch = { venue: string; venue_source: 'site'; venue_id: number | null; hall_capacity: number | null }
  const patches = new Map<number, Patch>()
  const how: Record<string, number> = {}, matchHow: Record<string, number> = {}
  const misses: Record<string, unknown>[] = [], unmatched = new Map<string, number>(), samples: Record<string, unknown>[] = []
  for (const r of todo) {
    const no = (r.source === 'sheet_teatr' ? 'Т' : '') + r.row_no
    const page = okUrl(r.event_url) ? pages.get(pageUrl(r.event_url)) : undefined
    if (typeof page !== 'string') {
      misses.push({ no, date: r.event_date, why: !r.event_url ? 'немає посилання' : page ? 'сторінка недоступна: ' + page.error : 'посилання не karabas' })
      continue
    }
    const p = venueFromPage(page, r.event_date)
    how[p.how] = (how[p.how] ?? 0) + 1
    if (!p.venue) {
      misses.push({ no, date: r.event_date, why: 'немає місця на сторінці', url: r.event_url, title: page.match(/<title>([^<]{0,200})/i)?.[1] })
      continue
    }
    const m = matchVenue(byCity, p.venue, r.city ?? p.city)
    matchHow[m.how] = (matchHow[m.how] ?? 0) + 1
    if (!m.v) { const k = `${p.venue} · ${r.city ?? p.city ?? '?'}`; unmatched.set(k, (unmatched.get(k) ?? 0) + 1) }
    patches.set(r.id, { venue: p.venue, venue_source: 'site', venue_id: m.v?.id ?? null, hall_capacity: m.v?.capacity ?? null })
    if (dry && m.how !== 'exact:city' && samples.length < 60) samples.push({ no, city: r.city, site: p.venue, how: p.how, hall: m.v ? `${m.v.name} · ${m.v.city} · ${m.v.capacity}` : null, match: m.how, options: m.options })
  }

  let updated = 0
  if (!dry) {
    for (const [id, p] of patches) {
      const { error: e } = await admin.from('launches').update(p).eq('id', id)
      if (!e) updated++
    }
  }
  const withCapacity = [...patches.values()].filter(p => p.hall_capacity).length
  const report = {
    dry_run: dry, venues: (vData ?? []).length, upcoming: rows.length, checked: todo.length, found: patches.size, with_capacity: withCapacity, updated,
    pages: urls.length, page_errors: [...pages.values()].filter(p => typeof p !== 'string').length, parse: how, match: matchHow,
    unmatched: [...unmatched].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, n]) => `${k} ×${n}`),
    samples, misses: misses.slice(0, 40), ms: Date.now() - started,
  }
  if (!dry && updated) {
    await admin.from('activity_log').insert({
      user_id: caller?.id ?? null, actor_email: caller ? (me?.email as string) ?? caller.email : 'Автоматично', action: 'event_venue.sync',
      details: { ...(cronToken ? { mode: 'cron' } : {}), found: patches.size, updated, with_capacity: withCapacity, missing: misses.length },
    })
  }
  return json(report)
})
