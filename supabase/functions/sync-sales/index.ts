// Продаж квитків по подіях зі звіту продажів Karabas (sale.karabas.com, «Загальний звіт» за посиланням).
// Забирає таблицю звіту, зіставляє кожен рядок (подія · дата · місто) із запусками і пише в launches:
// tickets_sold = «Разом, шт» (продано + у реалізації), tickets_detail, tickets_synced_at.
// Лише рекламований сеанс: якщо час події відомий із сайту, таблиці чи вручну (launches.event_time), беруться тільки
// сеанси з цим часом; інші сеанси того ж дня не додаються. Без надійного часу — усі сеанси події цього дня.
// Звітів може бути кілька: посилання — у таблиці sales_report_links (сторінка «Налаштування», лише власник).
// Однакові рядки з різних звітів не дублюються. Викликати можуть власник і редактори.
// { "check_report_url": "…" } — власник перевіряє посилання перед додаванням (нічого не пише).
// Тіло: {} | { "dry_run": true } — лише показати зіставлення без запису
//       | { "launch_id": 123 } — оновити лише одну подію (кнопка в картці події)
// Щодня о 9:00 за Києвом функцію викликає pg_cron (заголовок x-cron-token = app_settings.cron_token, тіло { "cron": true }).
// Кожне оновлення пише знімок у launch_ticket_snapshots (подія · день) для майбутніх подій — з них рахуються продажі по днях.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

interface SaleRow {
  title: string
  session: string
  date: string
  time: string | null
  city: string
  organizer: string
  sold: number
  sold_sum: number
  reserved: number
  reserved_sum: number
  qty: number
  sum: number
  /** валюта сум (колонка «Валюта» звіту): UAH, PLN, EUR…; '' — невідомо */
  currency: string
  /** № звіту в списку sales_report_links (за порядком додавання) */
  rep: number
}
interface LaunchLite {
  id: number; row_no: number; source: string; event_name: string | null; city: string | null; event_date: string | null; tickets_sold: number | null
  event_time: string | null; event_time_source: string | null
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '’', nbsp: ' ', laquo: '«', raquo: '»' }
const unescape = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
const text = (h: string) => unescape(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
const int = (s: string) => Number(s.replace(/[^\d-]/g, '')) || 0
/** «Назва (дд.мм.рррр гг:хх), Місто» */
const SESSION = /\((\d\d)\.(\d\d)\.(\d{4})(?: (\d\d:\d\d))?\),\s*(.+)$/
const amount = (s: string) => Number(s.replace(/[\s\u00a0]/g, '').replace(',', '.')) || 0
/** «грн» / «UAH» / «zł» / «€» → код ISO. */
function curCode(s: string): string {
  const v = s.trim().toLowerCase()
  if (!v) return ''
  if (/^(грн|гривн|uah|₴)/.test(v)) return 'UAH'
  if (/^(zł|zl|pln|злот)/.test(v)) return 'PLN'
  if (/^(€|eur|євро|евро)/.test(v)) return 'EUR'
  if (/^(\$|usd|дол)/.test(v)) return 'USD'
  if (/^(kč|czk)/.test(v)) return 'CZK'
  if (/^(chf|fr)/.test(v)) return 'CHF'
  return /^[a-z]{3}$/.test(v) ? v.toUpperCase() : ''
}

/** Таблиця звіту: Подія | Захід | Валюта | Організатор | Продано, шт | Сума | У реалізації, шт | Сума | Знижка бонуси | Знижка промокод | Разом, шт | Разом */
function parseReport(html: string, rep: number): { rows: SaleRow[]; meta: Record<string, string>; listed: string[] } {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? []
  const meta: Record<string, string> = {}
  let rows: SaleRow[] = []
  for (const t of tables) {
    const trs = t.match(/<tr[\s\S]*?<\/tr>/gi) ?? []
    const cells = trs.map(tr => (tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? []).map(text))
    if (cells[0]?.[0] === 'Фільтр') {
      for (const c of cells.slice(1)) if (c.length >= 2) meta[c[0].replace(/:$/, '')] = c[1]
      continue
    }
    const head = cells[0] ?? []
    const iQty = head.findIndex(h => /^Разом, шт/i.test(h))
    if (head[0] !== 'Подія' || iQty < 0) continue
    const iSold = head.findIndex(h => /^Продано, шт/i.test(h))
    const iRes = head.findIndex(h => /^У реалізації, шт/i.test(h))
    const iCur = head.findIndex(h => /^Валюта/i.test(h))
    rows = cells.slice(1).flatMap(c => {
      const m = SESSION.exec(c[1] ?? '')
      if (!m) return [] // «Итого» та службові рядки
      return [{
        title: c[0], session: c[1], date: `${m[3]}-${m[2]}-${m[1]}`, time: m[4] ?? null, city: m[5], organizer: c[3] ?? '',
        sold: int(c[iSold] ?? ''), sold_sum: amount(c[iSold + 1] ?? ''), reserved: int(c[iRes] ?? ''), reserved_sum: amount(c[iRes + 1] ?? ''),
        qty: int(c[iQty]), sum: amount(c[iQty + 1] ?? ''), currency: iCur >= 0 ? curCode(c[iCur] ?? '') : '', rep,
      }]
    })
  }
  const listed = (meta['Мероприятия'] ?? '').split(/;\s+/).map(x => x.trim()).filter(Boolean)
  for (const k of Object.keys(meta)) meta[k] = meta[k].slice(0, 300)
  return { rows, meta, listed }
}

/** Об’єднання кількох звітів: однаковий рядок (той самий сеанс, організатор і цифри) з різних звітів береться один раз;
 *  події з фільтрів звітів, яких немає в жодній таблиці, — продажів ще не було (0 шт). */
function mergeReports(parts: { n: number; rows: SaleRow[]; listed: string[] }[]): SaleRow[] {
  const key = (r: SaleRow) => [r.session, r.organizer, r.sold, r.reserved, r.qty, r.sum].join('|')
  const out: SaleRow[] = []
  const have = new Map<string, number>()
  for (const p of parts) {
    const occ = new Map<string, SaleRow[]>()
    for (const r of p.rows) occ.set(key(r), [...(occ.get(key(r)) ?? []), r])
    for (const [k, rs] of occ) {
      const extra = rs.slice(have.get(k) ?? 0)
      out.push(...extra)
      have.set(k, Math.max(have.get(k) ?? 0, rs.length))
    }
  }
  const seen = new Set(out.map(r => r.session))
  for (const [ses, rep] of parts.flatMap(p => p.listed.map(x => [x, p.n] as const))) {
    const m = SESSION.exec(ses)
    if (!m || seen.has(ses)) continue
    seen.add(ses)
    out.push({
      title: ses.split(' (')[0].split(', ')[0], session: ses, date: `${m[3]}-${m[2]}-${m[1]}`, time: m[4] ?? null, city: m[5], organizer: '',
      sold: 0, sold_sum: 0, reserved: 0, reserved_sum: 0, qty: 0, sum: 0, currency: '', rep,
    })
  }
  return out
}

// Латинські літери з наголосами → без них («Zürich» = «Zurich», «Genève» = «Geneve»; й/ї не чіпаємо),
// латинські i/I з таблиць («Макарiв») → кириличні, апострофи й лапки геть, «Первомайск» = «Первомайськ»
const LATIN_EXTRA: Record<string, string> = { ø: 'o', ß: 'ss', ł: 'l', æ: 'ae', œ: 'oe', đ: 'd' }
const plainLatin = (s: string) => s.toLowerCase().normalize('NFD').replace(/([a-z])[\u0300-\u036f]+/g, '$1').normalize('NFC')
  .replace(/[øßłæœđ]/g, ch => LATIN_EXTRA[ch])
const norm = (s: string) => plainLatin(s).replace(/i/g, 'і').replace(/[ʼ'’`"«»]/g, '').replace(/ё/g, 'е')
const cityBase = (c: string | null) => norm((c ?? '').split(',')[0].split('(')[0]).replace(/ь/g, '').replace(/[^a-zа-яіїєґ0-9]/g, '')
// Одне місто різними мовами / написаннями (у звіті — місцевою мовою, у таблиці — як записали)
const CITY_NAMES = [
  ['Wien', 'Vienna', 'Wienna', 'Відень', 'Вена'], ['Milano', 'Milan', 'Мілан', 'Милан'], ['København', 'Copenhagen', 'Копенгаген'],
  ['Frankfurt', 'Frankfurt am Main', 'Франкфурт', 'Франкфурт-на-Майні'], ['Zürich', 'Zurich', 'Цюрих', 'Цюріх'],
  ['Genève', 'Geneva', 'Genf', 'Женева'], ['München', 'Munich', 'Мюнхен'], ['Köln', 'Cologne', 'Кельн'], ['Praha', 'Prague', 'Прага'],
  ['Warszawa', 'Warsaw', 'Варшава'], ['Kraków', 'Krakow', 'Cracow', 'Краків'], ['Gdańsk', 'Gdansk', 'Гданськ'],
  ['Düsseldorf', 'Dusseldorf', 'Дюссельдорф'], ['Roma', 'Rome', 'Рим'], ['Napoli', 'Naples', 'Неаполь'], ['Torino', 'Turin', 'Турин'],
  ['Firenze', 'Florence', 'Флоренція'], ['Bruxelles', 'Brussels', 'Брюссель'], ['Lisboa', 'Lisbon', 'Лісабон'], ['Den Haag', 'The Hague', 'Гаага'],
  ['Wrocław', 'Wroclaw', 'Вроцлав'], ['Poznań', 'Poznan', 'Познань'], ['Łódź', 'Lodz', 'Лодзь'], ['Vilnius', 'Вільнюс'], ['Rīga', 'Riga', 'Рига'],
]
const CITY_ALIAS = new Map(CITY_NAMES.flatMap(names => names.map(n => [cityBase(n), cityBase(names[0])] as const)))
const cityKey = (c: string | null) => { const k = cityBase(c); return CITY_ALIAS.get(k) ?? k }
const STOP = new Set(['біля', 'поблизу', 'про', 'для', 'від', 'та', 'and', 'the'])
// Місяць і рік у назві запуску («Вистава «Вій» лютий 2027») — не частина назви події
const MONTHS = /^(січень|січня|лютий|лютого|березень|березня|квітень|квітня|травень|травня|червень|червня|липень|липня|серпень|серпня|вересень|вересня|жовтень|жовтня|листопад|листопада|грудень|грудня)$/
const tokens = (s: string) => new Set(norm(s).replace(/[^a-zа-яіїєґ0-9]+/g, ' ').split(' ')
  .filter(t => t.length >= 3 && !STOP.has(t) && !MONTHS.test(t) && !/^(19|20)\d\d$/.test(t)).map(t => t.slice(0, 6)))
/** Те саме слово з іншим закінченням («crowe» / «crowe`s» → «crowes»). */
const sameWord = (t: string, b: Set<string>) => b.has(t) || (t.length >= 4 && [...b].some(x => x.length >= 4 && (x.startsWith(t) || t.startsWith(x))))
/** Схожість назв: спільні слова / слова коротшої назви («Конотопська відьма» ⊂ «Конотопська відьма. Гастролі театру…»)
 *  і окремо — частка слів назви запуску (строгіша, для перенесених подій). */
function score(name: string, r: SaleRow): { s: number; own: number } {
  const a = tokens(name)
  const b = tokens(r.title)
  for (const t of tokens(r.session.replace(/\(\d\d\.\d\d\.\d{4}.*$/, ''))) b.add(t)
  if (!a.size || !b.size) return { s: 0, own: 0 }
  let hit = 0
  for (const t of a) if (sameWord(t, b)) hit++
  return { s: hit / Math.min(a.size, tokens(r.title).size || b.size), own: hit / a.size }
}
/** Сьогодні й поточна година в Києві. */
const KYIV = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
function kyivNow() {
  const p = Object.fromEntries(KYIV.formatToParts(new Date()).map(x => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }
}
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

type Match = { rows: SaleRow[]; by: 'date' | 'moved'; other?: SaleRow[] }
/** Час рекламованого сеансу, якщо він надійний (сторінка події, таблиця, вручну; не зі звіту продажів). */
const TRUSTED_TIME = new Set(['site', 'sheet', 'manual'])
const launchTimes = (l: LaunchLite) =>
  l.event_time && TRUSTED_TIME.has(l.event_time_source ?? '') ? new Set(l.event_time.match(/\d{2}:\d{2}/g) ?? []) : null
/** Та сама дата й місто, назва збігається. Якщо відомий час рекламованого сеансу — лише сеанси з цим часом;
 *  інші сеанси дня (other) не рахуються і не віддаються іншим запускам як «перенесені». */
function matchDay(l: LaunchLite, byCity: Map<string, SaleRow[]>): Match | null {
  if (!l.event_date || !l.city) return null
  const day = (byCity.get(cityKey(l.city)) ?? []).filter(r => r.date === l.event_date)
    .map(r => ({ r, ...score(l.event_name ?? '', r) })).filter(x => x.s >= 0.6)
  if (!day.length) return null
  const best = Math.max(...day.map(x => x.s))
  const all = day.filter(x => x.s >= best - 1e-9).map(x => x.r)
  const want = launchTimes(l)
  const mine = want?.size ? all.filter(r => r.time && want.has(r.time)) : []
  if (!mine.length) return { rows: all, by: 'date' }
  return { rows: mine, by: 'date', other: all.filter(r => !mine.includes(r)) }
}
/** Подію перенесли: рядки звіту, які не забрав жоден запуск з точною датою, віддаємо найближчому за датою
 *  запуску тієї ж події в тому ж місті (±120 днів), у якого збігу за датою немає. */
function matchMoved(free: SaleRow[], rest: LaunchLite[]): Map<number, Match> {
  const groups = new Map<string, SaleRow[]>()
  for (const r of free) {
    const k = `${cityKey(r.city)}|${r.date}|${norm(r.title)}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const cand: { l: LaunchLite; rows: SaleRow[]; d: number }[] = []
  for (const rows of groups.values()) {
    const r = rows[0]
    const ls = rest.filter(l => l.event_date && cityKey(l.city) === cityKey(r.city))
      .map(l => ({ l, ...score(l.event_name ?? '', r), d: days(r.date, l.event_date!) }))
      .filter(x => x.s >= 0.8 && x.own >= 0.6 && x.d <= 120)
    if (!ls.length) continue
    const near = Math.min(...ls.map(x => x.d))
    for (const x of ls) if (x.d === near) cand.push({ l: x.l, rows, d: near })
  }
  const out = new Map<number, Match>()
  for (const c of cand.sort((a, b) => a.d - b.d)) if (!out.has(c.l.id)) out.set(c.l.id, { rows: c.rows, by: 'moved' })
  return out
}

/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

/**
 * Чи бачить учасник запуск. Запит іде від його імені, тож діють ті самі правила доступу бази (RLS):
 * межа даних робочого простору й обмеження учасника за роками або номерами запусків.
 */
async function seesLaunch(jwt: string, id: number): Promise<boolean> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data } = await db.from('launches').select('id').eq('id', id).maybeSingle()
  return !!data
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const body = await req.json().catch(() => ({}))
  const kyiv = kyivNow()
  // Щоденний запуск з pg_cron: перевіряємо токен і годину (cron стартує о 06:00 і 07:00 UTC — одна з них 9:00 у Києві)
  const cronToken = req.headers.get('x-cron-token')
  let caller: { id: string; email?: string } | null = null
  let jwt = ''
  let me: { role: string; email: string | null; access_years?: number[] | null; access_launches?: string[] | null } | null = null
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ error: 'Невірний токен' }, 401)
    if (body?.force !== true && kyiv.hour !== 9) return json({ ok: true, skipped: true, reason: `у Києві ${kyiv.hour}:00, оновлення о 9:00` })
  } else {
    jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    caller = authData?.user ?? null
    if (!caller) return json({ error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role, email, access_years, access_launches').eq('user_id', caller.id).maybeSingle()
    me = m
    if (me?.role !== 'owner' && me?.role !== 'editor') return json({ error: 'Оновлювати продажі можуть власник і редактори' }, 403)
  }
  const onlyId = Number.isInteger(body?.launch_id) ? Number(body.launch_id) : null
  const mode: 'cron' | 'manual' | 'launch' = cronToken ? 'cron' : onlyId ? 'launch' : 'manual'
  // Обмежений учасник оновлює продажі лише своїх запусків, по одному
  if (!cronToken && limited(me) && typeof body?.check_report_url !== 'string') {
    if (!onlyId) return json({ error: 'Учасники з обмеженим доступом до запусків не можуть оновлювати дані всього простору' }, 403)
    if (!(await seesLaunch(jwt, onlyId))) return json({ error: 'Запуск не знайдено' }, 404)
  }
  const dry = body?.dry_run === true
  // Перевірка посилання зі сторінки «Налаштування»: чи відкривається звіт і скільки в ньому подій
  if (typeof body?.check_report_url === 'string') {
    if (me?.role !== 'owner') return json({ error: 'Змінювати список звітів може лише власник' }, 403)
    let u: URL
    try { u = new URL(body.check_report_url.trim()) } catch { return json({ ok: false, error: 'Некоректне посилання' }) }
    if (u.protocol !== 'https:' || u.hostname !== 'sale.karabas.com') return json({ ok: false, error: 'Потрібне посилання на звіт sale.karabas.com (https://sale.karabas.com/Link.aspx?view=…)' })
    try {
      const res = await fetch(u.toString(), { signal: AbortSignal.timeout(90_000), headers: { 'User-Agent': 'Mozilla/5.0 (karabas-launches)' } })
      if (!res.ok) return json({ ok: false, error: `Звіт не відкрився: HTTP ${res.status}` })
      const p = parseReport(await res.text(), 0)
      if (!p.rows.length && !p.listed.length) return json({ ok: false, error: 'У звіті не знайдено таблиці з подіями — можливо, посилання застаріло' })
      const events = new Set(p.rows.map(r => `${r.title}|${r.date}|${r.city}`)).size
      return json({ ok: true, url: u.toString(), rows: p.rows.length, events, meta: p.meta })
    } catch (e) {
      return json({ ok: false, error: 'Звіт не відкрився: ' + (e as Error).message })
    }
  }

  // Список звітів — з «Налаштувань»
  const { data: links, error: linksErr } = await admin.from('sales_report_links').select('url').eq('active', true).order('id')
  if (linksErr) return json({ error: linksErr.message }, 500)
  const urls = (links ?? []).map(l => l.url as string)
  if (!urls.length) return json({ error: 'Не додано жодного звіту продажів — додайте посилання sale.karabas.com у «Налаштуваннях»' }, 500)

  const reports = await Promise.all(urls.map(async (url, i) => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000), headers: { 'User-Agent': 'Mozilla/5.0 (karabas-launches)' } })
      if (!res.ok) return { n: i + 1, error: `HTTP ${res.status}`, rows: [], listed: [], meta: {} as Record<string, string> }
      const p = parseReport(await res.text(), i + 1)
      return { n: i + 1, error: p.rows.length || p.listed.length ? null : 'таблицю з подіями не знайдено (можливо, посилання застаріло)', ...p }
    } catch (e) {
      return { n: i + 1, error: (e as Error).message, rows: [], listed: [], meta: {} as Record<string, string> }
    }
  }))
  const rows = mergeReports(reports)
  const reportInfo = reports.map(r => ({
    n: r.n, ok: !r.error, error: r.error, rows: r.rows.length, total: r.rows.reduce((s, x) => s + x.qty, 0),
    sales_period: r.meta['Период продаж'] ?? null, events_period: r.meta['Период мероприятий'] ?? null,
  }))
  if (!rows.length) return json({ ok: false, error: 'Звіти продажів недоступні: ' + reportInfo.map(r => `№${r.n} — ${r.error}`).join('; '), reports: reportInfo })

  const dates = rows.map(r => r.date).sort()
  const from = new Date(Date.parse(dates[0]) - 150 * 86_400_000).toISOString().slice(0, 10)
  const to = new Date(Date.parse(dates[dates.length - 1]) + 150 * 86_400_000).toISOString().slice(0, 10)
  const launches: LaunchLite[] = []
  for (let off = 0; ; off += 1000) { // PostgREST віддає не більше 1000 рядків за запит
    const { data, error: lErr } = await admin.from('launches')
      .select('id, row_no, source, event_name, city, event_date, tickets_sold, event_time, event_time_source')
      .gte('event_date', from).lte('event_date', to).order('id').range(off, off + 999)
    if (lErr) return json({ error: lErr.message }, 500)
    launches.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const byCity = new Map<string, SaleRow[]>()
  for (const r of rows) {
    const k = cityKey(r.city)
    byCity.set(k, [...(byCity.get(k) ?? []), r])
  }

  const now = new Date().toISOString()
  const used = new Set<SaleRow>()
  const linked: { id: number; row_no: number; source: string; event_name: string | null; city: string | null; event_date: string | null; qty: number; from: number | null; by: Match['by']; report_date: string }[] = []
  const updates: { id: number; event_date: string | null; tickets_sold: number; tickets_detail: { sold: number; reserved: number; sum: number }; tickets_synced_at: string }[] = []
  const dayMatch = new Map<number, Match>()
  for (const l of launches) {
    const m = matchDay(l, byCity)
    if (m) { dayMatch.set(l.id, m); m.rows.forEach(r => used.add(r)) }
  }
  // Сеанси, які не рекламувались (інший час того ж дня), — не «вільні» рядки для перенесених подій
  const otherSessions = new Set<SaleRow>()
  for (const m of dayMatch.values()) for (const r of m.other ?? []) if (!used.has(r)) otherSessions.add(r)
  for (const r of otherSessions) used.add(r)
  const movedMatch = matchMoved(rows.filter(r => !used.has(r)), launches.filter(l => !dayMatch.has(l.id)))
  for (const l of launches) {
    const m = dayMatch.get(l.id) ?? movedMatch.get(l.id)
    if (!m) continue
    if (onlyId && l.id !== onlyId) { m.rows.forEach(r => used.add(r)); continue }
    m.rows.forEach(r => used.add(r))
    const qty = m.rows.reduce((s, r) => s + r.qty, 0)
    const detail = {
      by: m.by,
      report_date: m.rows[0].date,
      sold: m.rows.reduce((s, r) => s + r.sold, 0),
      reserved: m.rows.reduce((s, r) => s + r.reserved, 0),
      sum: Math.round(m.rows.reduce((s, r) => s + r.sum, 0) * 100) / 100,
      currency: m.rows.find(r => r.currency)?.currency ?? 'UAH',
      sessions: m.rows.map(r => ({ title: r.title, session: r.session, date: r.date, time: r.time, city: r.city, organizer: r.organizer, sold: r.sold, reserved: r.reserved, qty: r.qty, sum: r.sum, report: r.rep })),
    }
    updates.push({ id: l.id, event_date: l.event_date, tickets_sold: qty, tickets_detail: detail, tickets_synced_at: now })
    linked.push({ id: l.id, row_no: l.row_no, source: l.source, event_name: l.event_name, city: l.city, event_date: l.event_date, qty, from: l.tickets_sold, by: m.by, report_date: m.rows[0].date })
  }
  const unmatched = rows.filter(r => !used.has(r)).map(r => ({ title: r.title, date: r.date, time: r.time, city: r.city, qty: r.qty }))

  let failed = 0
  if (!dry) {
    for (let i = 0; i < updates.length; i += 25) {
      const chunk = updates.slice(i, i + 25)
      const res = await Promise.all(chunk.map(u => admin.from('launches').update({ tickets_sold: u.tickets_sold, tickets_detail: u.tickets_detail, tickets_synced_at: u.tickets_synced_at }).eq('id', u.id)))
      failed += res.filter(r => r.error).length
    }
  }

  // Знімок на сьогодні (київська дата) — для майбутніх подій; кнопка в картці пише знімок завжди
  const snaps = updates
    .filter(u => onlyId ? u.id === onlyId : !!u.event_date && u.event_date >= kyiv.day)
    .map(u => ({ launch_id: u.id, day: kyiv.day, tickets_sold: u.tickets_sold, sold: u.tickets_detail.sold, reserved: u.tickets_detail.reserved, sum: u.tickets_detail.sum, source: mode, taken_at: now }))
  let snapFailed = 0
  if (!dry) {
    for (let i = 0; i < snaps.length; i += 200) {
      const { error } = await admin.from('launch_ticket_snapshots').upsert(snaps.slice(i, i + 200), { onConflict: 'launch_id,day' })
      if (error) { snapFailed += Math.min(200, snaps.length - i); console.error('snapshots', error.message) }
    }
  }

  const report = {
    ok: true,
    dry_run: dry,
    mode,
    launch_id: onlyId,
    launch: onlyId ? linked.find(x => x.id === onlyId) ?? null : undefined,
    snapshots: snaps.length - snapFailed,
    snapshot_day: kyiv.day,
    report_rows: rows.length,
    report_total: rows.reduce((s, r) => s + r.qty, 0),
    reports: reportInfo,
    linked_count: linked.length,
    changed_count: linked.filter(x => x.from !== x.qty).length,
    moved_count: linked.filter(x => x.by === 'moved').length,
    unmatched_count: unmatched.length,
    other_sessions: otherSessions.size,
    failed,
    linked,
    unmatched,
    synced_at: now,
  }
  if (!dry) {
    const { error: logErr } = await admin.from('activity_log').insert({
      user_id: caller?.id ?? null,
      actor_email: caller ? me?.email ?? caller.email : 'Автоматично · щодня о 9:00',
      action: 'sales.sync',
      launch_id: onlyId,
      details: { ...report, linked: linked.filter(x => x.from !== x.qty).slice(0, 200), unmatched: mode === 'launch' ? [] : unmatched },
    })
    if (logErr) console.error('activity_log', logErr.message)
  }
  return json(report)
})
