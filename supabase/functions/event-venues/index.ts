// Місце проведення для майбутніх запусків — зі сторінки події на karabas.com.
//  • Джерело: заголовок сторінки «Назва 2026-12-18 19:00 (Зал, InStock)» для дати запуску,
//    запасне — schema.org Event location (Place) на дату запуску або єдина подія сторінки.
//  • Сторінка /tag=…: якщо місто запуску є серед подій — зал події на дату запуску; інакше (тур країною)
//    усі події «дд.мм Місто — Зал; …», ємність — сума залів, якщо відомі всі.
//  • Пише launches.venue (venue_source = 'site'), а якщо зал знайдено в довіднику venues
//    (за адресою залу зі schema.org streetAddress, інакше назва + місто) — ще venue_id і hall_capacity.
//    Ручне місце (venue_source = 'manual') не чіпає.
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
type Venue = { id: number; name: string; city: string; capacity: number | null; address: string | null }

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

/** Події з даними schema.org на сторінці: кожна подія — окремий <script type="application/ld+json"> з location Place. */
type PageEvent = { date: string; venue: string; city: string | null; address: string | null; url: string | null }
const jstr = (s: string) => { try { return JSON.parse(`"${s}"`) as string } catch { return s } }
export function pageEvents(html: string): PageEvent[] {
  const out: PageEvent[] = []
  for (const chunk of html.split(/<\/script>/i)) {
    const loc = chunk.search(/"location"\s*:\s*\{/)
    if (loc < 0 || !/"@type"\s*:\s*"Place"/.test(chunk)) continue
    const date = chunk.match(/"startDate"\s*:\s*"(\d{4}-\d{2}-\d{2})/)?.[1]
    const tail = chunk.slice(loc)
    const name = tail.match(/"name"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1]
    if (!date || !name) continue
    const city = tail.match(/"addressLocality"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1]
    const street = tail.match(/"streetAddress"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1]
    const url = tail.match(/"@id"\s*:\s*"(https:\/\/[^"#]+)/)?.[1] ?? null
    out.push({ date, venue: clean(jstr(name)).replace(/`/g, "'"), city: city ? clean(jstr(city)) : null, address: street ? clean(jstr(street)) : null, url })
  }
  // одна подія може повторюватися (кілька мов / блоків) — лишаємо унікальні дата + зал
  const seen = new Set<string>()
  return out.filter(e => { const k = `${e.date}|${norm(e.venue)}`; if (seen.has(k)) return false; seen.add(k); return true })
}

/** Перелік подій туру (schema.org ItemList) — лише посилання й дати, без залів. */
export function listedEvents(html: string): { url: string; date: string }[] {
  const out = new Map<string, string>()
  for (const m of html.matchAll(/"@type"\s*:\s*"Event"\s*,\s*"@id"\s*:\s*"(https:\/\/[^"]+)"[^{}]*?"startDate"\s*:\s*"(\d{4}-\d{2}-\d{2})/g)) out.set(m[1], m[2])
  return [...out].map(([url, date]) => ({ url, date }))
}

/** Місце проведення з HTML сторінки для дати запуску. */
function venueFromPage(html: string, date: string, city: string | null): { venue: string | null; city: string | null; address: string | null; how: string } {
  const plain = html.replace(/&nbsp;|&#160;/g, ' ')
  const evs = pageEvents(html)
  const sameDay = evs.filter(e => e.date === date)
  // 1) заголовок «Назва 2026-12-18 19:00 (Зал, InStock)» або «(Місто, Зал)»
  for (const m of plain.matchAll(/(\d{4}-\d{2}-\d{2}) \d{2}:\d{2} \(((?:[^()<>]|\([^()<>]*\)){2,200})\)/g)) {
    if (m[1] !== date) continue
    const parts = m[2].split(',').map(s => s.trim()).filter(Boolean)
    while (parts.length > 1 && STATUS.test(parts[parts.length - 1])) parts.pop()
    const cities = [city, ...sameDay.map(e => e.city)].filter(Boolean).map(c => norm(c!))
    if (parts.length > 1 && cities.includes(norm(parts[0]))) parts.shift()
    const v = clean(parts.join(', '))
    if (v) return { venue: v, city: sameDay[0]?.city ?? null, address: (sameDay[0] ?? (evs.length === 1 ? evs[0] : undefined))?.address ?? null, how: 'title' }
  }
  // 2) schema.org Event → location Place на дату запуску; якщо подія на сторінці одна — її зал
  //    (заголовок сторінки буває з датою іншого сеансу)
  const pick = sameDay[0] ?? (evs.length === 1 ? evs[0] : undefined)
  if (pick) return { venue: pick.venue, city: pick.city, address: pick.address, how: 'ld+json' }
  return { venue: null, city: null, address: null, how: 'none' }
}

/** Ключ адреси: без регістру, пунктуації, пробілів і країни в кінці. */
export const addrKey = (s: string) => norm(s).replace(/ (deutschland|germany|czechia|czech republic|polska|poland|schweiz|switzerland|österreich|austria|danmark|denmark|nederland|netherlands|niederlande|italia|italy|españa|spain|france|belgien|belgium|united kingdom|uk)$/, '').replace(/ /g, '')

/** Зал з довідника: за адресою (якщо сторінка її дає) → точна назва в місті → назва містить / міститься в місті.
 *  Серед кількох — найновіший (найбільший id). */
function matchVenue(byCity: Map<string, Venue[]>, venue: string, city: string | null, address?: string | null, byAddr?: Map<string, Venue[]>): { v: Venue | null; how: string; options: number } {
  const n = norm(venue)
  let atAddr = address && byAddr ? byAddr.get(addrKey(address)) ?? [] : []
  // Однакова адреса («Bahnhofstraße 1», «вул. Соборна, 1») буває в різних містах: зал іншого міста
  // беремо за адресою лише тоді, коли збігається й назва (інше написання міста: Zürich / Zurich)
  if (atAddr.length && city) {
    const inCity = atAddr.filter(v => norm(v.city) === norm(city))
    atAddr = inCity.length ? inCity : atAddr.filter(v => { const vn = norm(v.name); return vn === n || (vn.length >= 4 && (n.includes(vn) || vn.includes(n))) })
  }
  if (atAddr.length) {
    // кілька залів за однією адресою — той, чия назва збігається з назвою з сайту, інакше найновіший
    const named = atAddr.filter(v => { const vn = norm(v.name); return vn === n || (vn.length >= 4 && (n.includes(vn) || vn.includes(n))) })
    const pool = named.length ? named : atAddr
    return { v: pool.reduce((a, b) => (b.id > a.id ? b : a)), how: named.length ? 'address+name' : 'address', options: atAddr.length }
  }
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
        const { data: d, error: e } = await admin.from('venues').select('id, name, city, capacity, address').order('id').range(from, from + 999)
        if (e) return { data: null, error: e }
        list.push(...(d as Venue[]))
        if ((d ?? []).length < 1000) return { data: list, error: null }
      }
    })(),
  ])
  if (error || vErr) return json({ error: (error ?? vErr)!.message }, 500)
  const rows = (data ?? []) as Row[]
  const byCity = new Map<string, Venue[]>()
  const byAddr = new Map<string, Venue[]>()
  for (const v of (vData ?? []) as Venue[]) {
    const k = norm(v.city); byCity.set(k, [...(byCity.get(k) ?? []), v])
    if (v.address) { const a = addrKey(v.address); if (a.length >= 6) byAddr.set(a, [...(byAddr.get(a) ?? []), v]) }
  }
  const todo = rows.filter(r => r.venue_source !== 'manual' && (all || !r.venue))

  const pageUrl = (u: string) => u.trim().replace(/[?#].*$/, '').replace(/^(https?:\/\/)(.*)$/i, (_, p: string, rest: string) => p + rest.replace(/\/{2,}/g, '/')).replace(/\/order\/?$/, '/')
  const okUrl = (u: string | null): u is string => !!u && /^https:\/\/([a-z0-9-]+\.)?karabas\.(com|co|pl|de|ch|cz|dk|it|es)\//i.test(u.trim())
  const urls = [...new Set(todo.map(r => r.event_url).filter(okUrl).map(pageUrl))]
  const pages = new Map<string, string | { error: string }>()
  const fetchAll = async (list: string[]) => {
    for (let i = 0; i < list.length; i += CONCURRENCY) {
      await Promise.all(list.slice(i, i + CONCURRENCY).map(async u => {
        try {
          const res = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Mozilla/5.0 (karabas-launches)', 'Accept-Language': 'uk' } })
          pages.set(u, res.ok ? await res.text() : { error: `HTTP ${res.status}` })
          if (!res.ok) await res.body?.cancel().catch(() => {})
        } catch (e) { pages.set(u, { error: (e as Error).name === 'TimeoutError' ? 'таймаут' : (e as Error).message }) }
      }))
    }
  }
  await fetchAll(urls)
  // Тур (сторінка /tag=…): зали беремо з подій на сторінці; якщо там лише перелік посилань — відкриваємо кожну подію
  const isTour = (u: string) => /\/tag=/i.test(u)
  const MAX_TOUR = 25
  const tourLinks = (html: string) => (pageEvents(html).length ? [] : listedEvents(html).slice(0, MAX_TOUR))
  await fetchAll([...new Set(urls.filter(isTour).flatMap(u => {
    const h = pages.get(u)
    return typeof h === 'string' ? tourLinks(h).map(e => pageUrl(e.url)) : []
  }))].filter(u => okUrl(u) && !pages.has(u)))
  const tourEvents = (html: string): PageEvent[] => {
    const evs = pageEvents(html)
    if (evs.length) return evs
    return tourLinks(html).flatMap(l => {
      const h = pages.get(pageUrl(l.url))
      if (typeof h !== 'string') return []
      const e = pageEvents(h)
      const hit = e.find(x => x.date === l.date) ?? (e.length === 1 ? e[0] : undefined)
      return hit ? [{ ...hit, url: hit.url ?? l.url }] : []
    })
  }
  const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`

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
    if (isTour(r.event_url!)) {
      let evs = tourEvents(page).sort((a, b) => a.date.localeCompare(b.date))
      // Місто запуску є серед подій (сторінка міста з кількома датами) — беремо подію на дату запуску;
      // увесь тур — лише коли в рядку країна / «тур»
      const inCity = r.city ? evs.filter(e => e.city && norm(e.city) === norm(r.city!)) : []
      if (inCity.length) { const day = inCity.filter(e => e.date === r.event_date); evs = day.length ? day : inCity }
      if (evs.length > 1 && evs.every(e => norm(e.venue) === norm(evs[0].venue) && norm(e.city ?? '') === norm(evs[0].city ?? ''))) evs = [evs[0]]
      if (evs.length > 1) {
        how.tour = (how.tour ?? 0) + 1
        const halls = evs.map(e => matchVenue(byCity, e.venue, e.city, e.address, byAddr).v)
        for (const [i, e] of evs.entries()) if (!halls[i]) { const k = `${e.venue} · ${e.city ?? '?'}`; unmatched.set(k, (unmatched.get(k) ?? 0) + 1) }
        const venue = evs.map(e => `${ddmm(e.date)} ${e.city ? e.city + ' — ' : ''}${e.venue}`).join('; ')
        // Ємність туру — сума залів, лише якщо відомі всі
        const cap = halls.every(h => h?.capacity) ? halls.reduce((s, h) => s + h!.capacity!, 0) : null
        patches.set(r.id, { venue, venue_source: 'site', venue_id: null, hall_capacity: cap })
        if (dry && samples.length < 60) samples.push({ no, city: r.city, tour: venue, events: evs.length, capacity: cap })
        continue
      }
      if (evs.length === 1) {
        // одна подія (або всі в тому самому залі) — як звичайна подія, але місто беремо з події (у рядку буває країна)
        const e = evs[0]
        how.tour1 = (how.tour1 ?? 0) + 1
        const m = matchVenue(byCity, e.venue, e.city ?? r.city, e.address, byAddr)
        matchHow[m.how] = (matchHow[m.how] ?? 0) + 1
        if (!m.v) { const k = `${e.venue} · ${e.city ?? '?'}`; unmatched.set(k, (unmatched.get(k) ?? 0) + 1) }
        const venue = e.city && norm(e.city) !== norm(r.city ?? '') ? `${e.city} — ${e.venue}` : e.venue
        patches.set(r.id, { venue, venue_source: 'site', venue_id: m.v?.id ?? null, hall_capacity: m.v?.capacity ?? null })
        if (dry && samples.length < 60) samples.push({ no, city: r.city, tag: venue, hall: m.v ? `${m.v.name} · ${m.v.city} · ${m.v.capacity}` : null, match: m.how })
        continue
      }
      misses.push({ no, date: r.event_date, why: 'на сторінці туру немає подій', url: r.event_url })
      continue
    }
    const p = venueFromPage(page, r.event_date, r.city)
    how[p.how] = (how[p.how] ?? 0) + 1
    if (!p.venue) {
      misses.push({ no, date: r.event_date, why: 'немає місця на сторінці', url: r.event_url, title: page.match(/<title>([^<]{0,200})/i)?.[1] })
      continue
    }
    const m = matchVenue(byCity, p.venue, r.city ?? p.city, p.address, byAddr)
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
