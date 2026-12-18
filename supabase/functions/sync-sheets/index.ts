// Синхронізація з робочими Google-таблицями. Список таблиць — workspace_config.sheets (Налаштування);
// якщо його немає — українські: основна «Карабас target UKR» (аркуш «Запуски Карабас 2026») і «запуски teatr.org».
// Формати: ua_main, ua_teatr, eu_region («Запуски Карабас REGION»: ID групи немає — групу Meta шукаємо за назвою з колонки K).
// Рядок таблиці ↔ запуск: в українських — за № рядка (він стоїть у таблиці); в європейській — за посиланням на подію
//   і датою події (див. matchByContent), тож вставка чи пересортування рядків нічого не переплутує. Якщо рядок переїхав,
//   № запуску оновлюється (moved); запуски, яких у таблиці вже немає, не видаляються — лише показуються (not_in_sheet).
// { "check_sheet": { id, gid, format } } — лише прочитати таблицю й показати, що з неї вийде (без запису; власник).
// • нові рядки таблиць, яких ще немає в базі, додаються як запуски;
// • в наявних запусках (події не старші за FILL_DAYS днів) заповнюються лише ПОРОЖНІ поля —
//   правки, зроблені в застосунку, ніколи не перезаписуються.
// Таблиці читаються як CSV-експорт, тож для кожної потрібен доступ «Усі, хто має посилання — читач».
// • з { "overwrite_from": "YYYY-MM-DD" } у запусках з датою старту РК від цієї дати (або, якщо старту немає, з подією від неї)
//   поля таблиці перезаписуються значеннями з таблиці (таблиця — джерело правди); порожні клітинки нічого не стирають.
//   Статуси, галочки «Запуск» / «Звіт», примітки й дані з Meta не чіпаються. Поля, які змінювали вручну в застосунку
//   (launch.update у журналі), теж лишаються як є — вони потрапляють у звіт як kept_app_edits. { "dry_run": true } — лише показати зміни.
//   { "overwrite_fields": ["task_date", "start_date", "event_date"] } — перезаписати лише ці поля.
// Викликати можуть власник і редактори, а також сервісний виклик із заголовком x-cron-token = app_settings.cron_token.
// Щодня о 9:00 за Києвом pg_cron викликає функцію з { "cron": true }: нові рядки, дозаповнення й перезапис із таблиць
// для запусків зі стартом РК за останні CRON_OVERWRITE_DAYS днів і пізніше (ручні правки в застосунку зберігаються).
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

const YEAR = 2026
const NEW_WINDOW = 150 // нові рядки шукаємо серед останніх N номерів таблиці
const FILL_DAYS = 45 // дозаповнюємо запуски з подіями від (сьогодні − N днів)
const CRON_OVERWRITE_DAYS = 60 // щоденний запуск перезаписує з таблиць запуски зі стартом РК від (сьогодні − N днів)

type Format = 'ua_main' | 'ua_teatr' | 'eu_region'
const FORMATS: Format[] = ['ua_main', 'ua_teatr', 'eu_region']
type Sheet = { key: string; source: string; label: string; id: string; gid: string; format: Format; active?: boolean }
const DEFAULT_SHEETS: Sheet[] = [
  { key: 'main', source: 'sheet_2026', label: 'Карабас target UKR', id: '1yDGi700W4LJoU-e_b11-I5Yc9B2A1HrPI4VVCdz6gdQ', gid: '1629498957', format: 'ua_main' },
  { key: 'teatr', source: 'sheet_teatr', label: 'запуски teatr.org', id: '1QE9nhxw9qzhxIL-qoq6gaGj21SOEyGgLr1ZVGMqQHCU', gid: '0', format: 'ua_teatr' },
]
const sheetUrl = (s: Pick<Sheet, 'id' | 'gid'>) => `https://docs.google.com/spreadsheets/d/${s.id}/edit#gid=${s.gid}`
const GRAPH = `https://graph.facebook.com/${Deno.env.get('META_API_VERSION') ?? 'v26.0'}`

/** Таблиці простору з налаштувань; без налаштувань — українські за замовчуванням. */
function validSheet(x: unknown): Sheet | null {
  const o = (x ?? {}) as Record<string, unknown>
  const id = String(o.id ?? '').trim(), gid = String(o.gid ?? '0').trim(), format = String(o.format ?? '') as Format
  if (!/^[\w-]{20,80}$/.test(id) || !/^\d{1,12}$/.test(gid) || !FORMATS.includes(format)) return null
  const source = String(o.source ?? '').trim()
  if (!/^[a-z0-9_]{2,40}$/.test(source)) return null
  return { key: String(o.key ?? source), source, label: String(o.label ?? '').trim() || source, id, gid, format, active: o.active !== false }
}
// deno-lint-ignore no-explicit-any
async function loadSheets(admin: any): Promise<Sheet[]> {
  const { data, error } = await admin.from('workspace_config').select('value').eq('key', 'sheets').maybeSingle()
  if (error || !data?.value) return DEFAULT_SHEETS
  const list = (Array.isArray(data.value.sheets) ? data.value.sheets : []).map(validSheet).filter(Boolean) as Sheet[]
  return list.filter(s => s.active !== false)
}

type L = Record<string, unknown> & { row_no: number }

/** RFC 4180: лапки, коми й переноси рядків усередині клітинок. */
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

const str = (x?: string) => { const s = (x ?? '').replace(/\r\n/g, '\n').trim(); return s || null }
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
function ymd(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null
}
function fullDate(x?: string) {
  const m = (x ?? '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
  return m ? ymd(+m[3], +m[2], +m[1]) : null
}
function plainNum(x?: string) {
  const s = (x ?? '').trim().replace(/[\s ]/g, '').replace(',', '.')
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null
}
function money(x?: string) {
  const s = (x ?? '').trim()
  if (!s.startsWith('$')) return null
  const n = Number(s.slice(1).replace(/[\s ]/g, '').replace(',', '.'))
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}
const DAY = 86_400_000

/** «05.12» основної таблиці: рік події, а якщо виходить > 60 днів після події — попередній рік.
 *  Повна дата «05.12.2026» / «05.12.26» береться як є (так у таблиці 2026 записано колонку «Старт РК»). */
function shortMain(x: string | undefined, ev: Date | null) {
  const f = (x ?? '').trim().match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2}|\d{4})$/)
  if (f) { const y = +f[3]; return ymd(y < 100 ? y + 2000 : y, +f[2], +f[1]) }
  const m = (x ?? '').trim().match(/^(\d{1,2})[.\-/](\d{1,2})$/)
  if (!m) return null
  const y = ev ? ev.getUTCFullYear() : YEAR
  let d = ymd(y, +m[2], +m[1])
  if (d && ev && (d.getTime() - ev.getTime()) / DAY > 60) d = ymd(y - 1, +m[2], +m[1])
  return d
}
/** «05.12» / «05.12.26» таблиці teatr.org: найближча дата, не пізніша за подію. */
function shortTeatr(x: string | undefined, ev: Date | null) {
  const m = (x ?? '').trim().match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/)
  if (!m) return null
  if (m[3]) { const y = +m[3]; return ymd(y < 100 ? y + 2000 : y, +m[2], +m[1]) }
  if (!ev) return ymd(YEAR, +m[2], +m[1])
  for (const y of [ev.getUTCFullYear(), ev.getUTCFullYear() - 1]) {
    const c = ymd(y, +m[2], +m[1])
    if (c && c <= ev) return c
  }
  return ymd(ev.getUTCFullYear(), +m[2], +m[1])
}

function mainRow(r: string[]): L | null {
  if (!/^\d+$/.test((r[0] ?? '').trim()) || !(str(r[1]) || str(r[7]))) return null
  const ev = fullDate(r[4])
  const notes: string[] = []
  const daily = plainNum(r[13]), total = plainNum(r[14])
  if (str(r[13]) && daily === null) notes.push('Добовий: ' + str(r[13]))
  if (str(r[14]) && total === null) notes.push('Загальний: ' + str(r[14]))
  const head = (r[21] ?? '').trim().toUpperCase()
  return {
    row_no: Number(r[0]), year: YEAR, source: 'sheet_2026',
    campaign_type: str(r[1]), task_date: iso(shortMain(r[2], ev)), start_date: iso(shortMain(r[3], ev)),
    event_date: iso(ev), event_name: str(r[7]), city: str(r[8]), event_url: str(r[9]),
    adset_id: str(r[11]), status: str(r[12]) ?? 'стоп',
    daily_budget: daily, total_budget: total, budget_note: notes.join('\n') || null,
    note: str(r[15]), creative_link: str(r[16]),
    is_launched: (r[17] ?? '').trim().toUpperCase() === 'TRUE',
    is_reported: (r[18] ?? '').trim().toUpperCase() === 'TRUE',
    brief: str(r[19]), ad_text: str(r[20]), headline: ['TRUE', 'FALSE', ''].includes(head) ? null : str(r[21]),
  }
}

function teatrRow(r: string[]): L | null {
  if (!/^\d+$/.test((r[0] ?? '').trim()) || !(str(r[1]) || str(r[11]) || str(r[6]))) return null
  const ev = fullDate(r[4])
  const notes: string[] = []
  if (str(r[18])) notes.push(str(r[18])!)
  if (str(r[7])) notes.push('Час події: ' + str(r[7]))
  const daily = plainNum(r[13])
  if (str(r[13]) && daily === null) notes.push(str(r[13])!)
  const aid = str(r[11])
  return {
    row_no: Number(r[0]), year: YEAR, source: 'sheet_teatr',
    campaign_type: str(r[1]), task_date: iso(shortTeatr(r[2], ev)), start_date: iso(shortTeatr(r[3], ev)),
    event_date: iso(ev), event_name: str(r[6]), city: str(r[8]), event_url: str(r[9]),
    adset_id: aid, status: str(r[12]) ?? 'стоп',
    daily_budget: daily, total_budget: plainNum(r[14]), budget_note: str(r[17]),
    note: notes.join('\n') || null, creative_link: str(r[19]),
    brief: str(r[20]), ad_text: str(r[21]),
    is_launched: !!aid, is_reported: false,
    spent_usd: money(r[16]) ?? money(r[15]),
  }
}

// ───────── Європейська таблиця «Запуски Карабас REGION» ─────────
// A №, B тип РК / кабінет (Karabas Region, Go2Show), C задача, D старт РК, E дата події, G назва, H час (або країна / майданчик),
// I місто, J URL, K назва групи в Meta («Місто / 23.12.2026 / Подія / 20:00»), L статус, M добовий, N загальний,
// O крео, P ставка за запуск, Q оплата, R примітка (бюджет, таргетинг), S… — службові позначки.
// Номери в колонці A наприкінці дублюються, тож № запуску — порядковий номер рядка даних.

const TIME_RE = /^(\d{1,2})[:\-.](\d{2})$/
const normTime = (x?: string | null) => {
  const m = (x ?? '').trim().match(TIME_RE)
  return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null
}
/** «05.12», «29-05», «05.12.26», «05.12.2026» → найближча до anchor дата.
 *  side 'after' — не раніше за anchor − 7 днів (подія, оплата); 'before' — не пізніше за anchor + 7 днів
 *  (старт РК і задача не бувають після події: без цього «16.04» при події 18.10.2026 ставало 16.04.2027). */
function nearDate(x: string | undefined, anchor: Date | null, side: boolean | 'after' | 'before' = false): Date | null {
  const after = side === true || side === 'after', before = side === 'before'
  const m = (x ?? '').trim().match(/^(\d{1,2})[.,\-/](\d{1,2})(?:[.,\-/](\d{2,4}))?$/)
  if (!m) return null
  if (m[3]) { const y = +m[3]; return ymd(y < 100 ? y + 2000 : y, +m[2], +m[1]) }
  const a = anchor ?? new Date()
  let best: Date | null = null
  for (const y of [a.getUTCFullYear() - 1, a.getUTCFullYear(), a.getUTCFullYear() + 1]) {
    const c = ymd(y, +m[2], +m[1])
    if (!c) continue
    if (after && c.getTime() < a.getTime() - 7 * DAY) continue
    if (before && c.getTime() > a.getTime() + 7 * DAY) continue
    if (!best || Math.abs(c.getTime() - a.getTime()) < Math.abs(best.getTime() - a.getTime())) best = c
  }
  return best
}
/** Бюджет «88», «25зл», «20 ZL», «180уе», «$15» → число; з іншою валютою чи текстом — у примітку. */
function budgetVal(x?: string): { n: number | null; note: string | null } {
  const s = str(x)
  if (!s || s.startsWith('#')) return { n: null, note: null }
  const m = s.replace(/[\s ]/g, '').match(/^\$?(\d+(?:[.,]\d+)?)(зл|zl|pln|уе|у\.е\.?|usd|\$)?\.?$/i)
  return m ? { n: Math.round(Number(m[1].replace(',', '.')) * 100) / 100, note: null } : { n: null, note: s }
}
/** Колонка «Оплата»: «оплачено 19,03,2026», «рахунок від 8-10-2026 оплачено 23.10», «счет віставлен / 11-10», TRUE. */
function payText(raw: string | undefined, anchor: Date | null): Record<string, unknown> {
  const s = (raw ?? '').trim()
  const low = s.toLowerCase()
  if (!s || low === 'false') return {}
  if (low === 'true') return { pay_status: 'paid' }
  const dates = [...s.matchAll(/(\d{1,2})[.,\-/](\d{1,2})(?:[.,\-/](\d{2,4}))?/g)].map(m => iso(nearDate(`${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}`, anchor, true)))
  const paid = /оплач|оплоч|paid/.test(low)
  const inv = /сч[её]т|счте|рахун|invoice|faktur/.test(low)
  if (paid && inv) return { pay_status: 'paid', pay_invoice: s.replace(/\s*оплач.*$/i, '').trim() || null, pay_invoiced_at: dates[0] ?? null, pay_paid_at: dates[1] ?? null }
  if (paid) return { pay_status: 'paid', pay_paid_at: dates[0] ?? null }
  if (inv) return { pay_status: 'invoiced', pay_invoice: s, pay_invoiced_at: dates[0] ?? null }
  if (/^\d{1,2}[.,]\d{1,2}([.,]\d{2,4})?$/.test(s)) return { pay_status: 'paid', pay_paid_at: dates[0] ?? null } // лише дата — день оплати
  return {}
}

/** Посилання на подію без протоколу, www, параметрів і кінцевого «/» — для порівняння. */
const normUrl = (u: unknown) => String(u ?? '').trim().toLowerCase()
  .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
const normText = (x: unknown) => String(x ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
/** Ключ рядка європейської таблиці для «не повертати видалене»: посилання, дата події, місто. */
const contentKey = (source: unknown, r: Record<string, unknown>) =>
  `${source}|${normUrl(r.event_url) || normText(r.event_name)}|${r.event_date ?? ''}|${normText(r.city)}`

/**
 * Європейська таблиця: рядок таблиці ↔ запуск у базі за змістом, а не за номером рядка,
 * тож вставка, видалення чи пересортування рядків у таблиці не переплутує запуски.
 * 1) посилання + дата події (серед однакових — те саме місто, потім найближчий номер рядка);
 * 2) посилання + місто (дату події змінили в таблиці) — найближча дата;
 * 3) той самий номер рядка і та сама дата або місто (змінили посилання).
 * Без посилання замість нього — назва події.
 */
function matchByContent(rows: L[], db: L[]): Map<L, L> {
  const res = new Map<L, L>()
  const free = new Set(db)
  const byUrl = new Map<string, L[]>()
  for (const c of db) {
    const k = normUrl(c.event_url) || normText(c.event_name)
    if (k) byUrl.set(k, [...(byUrl.get(k) ?? []), c])
  }
  const keyOf = (r: L) => normUrl(r.event_url) || normText(r.event_name)
  const dist = (a: unknown, b: unknown) => (a && b ? Math.abs(Date.parse(String(a)) - Date.parse(String(b))) : Infinity)
  const best = (r: L, cands: L[]) => cands.filter(c => free.has(c)).sort((a, b) =>
    (normText(a.city) === normText(r.city) ? 0 : 1) - (normText(b.city) === normText(r.city) ? 0 : 1) ||
    Math.abs(a.row_no - r.row_no) - Math.abs(b.row_no - r.row_no))[0]
  const take = (r: L, c: L | undefined) => { if (c) { res.set(r, c); free.delete(c) } }
  // 1) посилання + дата події
  for (const r of rows) {
    const k = keyOf(r)
    if (k && r.event_date) take(r, best(r, (byUrl.get(k) ?? []).filter(c => c.event_date === r.event_date)))
  }
  // 2) посилання + місто, найближча дата
  for (const r of rows) {
    if (res.has(r)) continue
    const k = keyOf(r)
    if (!k) continue
    const cands = (byUrl.get(k) ?? []).filter(c => free.has(c) && normText(c.city) === normText(r.city))
    take(r, cands.sort((a, b) => dist(a.event_date, r.event_date) - dist(b.event_date, r.event_date))[0])
  }
  // 3) той самий номер рядка і та сама дата або місто
  const byNo = new Map(db.map(c => [c.row_no, c]))
  for (const r of rows) {
    if (res.has(r)) continue
    const c = byNo.get(r.row_no)
    if (c && free.has(c) && ((r.event_date && c.event_date === r.event_date) || (r.city && normText(c.city) === normText(r.city)))) take(r, c)
  }
  return res
}

function regionRows(raw: string[][], source: string): L[] {
  // Дата події з роком — опора для дат без року в сусідніх рядках
  const full = raw.map(r => fullDate(r[4]))
  const ref: (Date | null)[] = full.slice()
  for (let i = 1; i < ref.length; i++) if (!ref[i]) ref[i] = ref[i - 1]
  for (let i = ref.length - 2; i >= 0; i--) if (!full[i] && !ref[i]) ref[i] = ref[i + 1]
  // Старт РК (колонка D «старт РК»; якщо порожня — дата задачі з колонки C) — опора року для рядка:
  // з власною датою події з роком — не пізніше за неї; без неї — ланцюжком від сусіднього рядка
  // (таблиця йде в порядку запусків), а не від далекої події: спершу вниз, потім угору
  const leadCell = (r: string[]) => str(r[3]) ?? str(r[2])
  const lead: (Date | null)[] = raw.map((r, i) => (full[i] ? nearDate(leadCell(r) ?? undefined, full[i], 'before') : null))
  let prev: Date | null = null
  for (let i = 0; i < raw.length; i++) {
    if (!lead[i] && prev && leadCell(raw[i])) lead[i] = nearDate(leadCell(raw[i])!, prev)
    prev = lead[i] ?? prev
  }
  let next: Date | null = null
  for (let i = raw.length - 1; i >= 0; i--) {
    if (!lead[i] && leadCell(raw[i])) lead[i] = nearDate(leadCell(raw[i])!, next ?? ref[i])
    next = lead[i] ?? next
  }
  const out: L[] = []
  raw.forEach((r, i) => {
    const name0 = str(r[6]), url = str(r[9])
    if (!name0 && !url) return
    const anchor = lead[i] ?? full[i] ?? ref[i]
    const start = str(r[3]) ? lead[i] : null
    const task = nearDate(r[2], anchor, lead[i] || full[i] ? 'before' : false)
    const ev = full[i] ?? nearDate(r[4], anchor, true)
    // Час: колонка H або « / 17:00» у кінці назви
    let name = name0
    let time = normTime(r[7])
    const tail = name?.match(/\s*\/\s*(\d{1,2}[:\-.]\d{2})\s*$/)
    if (tail) { time = time ?? normTime(tail[1]); name = name!.slice(0, tail.index).trim() }
    const notes: string[] = []
    if (!normTime(r[7]) && str(r[7])) notes.push(str(r[7])!)
    const st = (r[11] ?? '').trim().toLowerCase()
    if (st && !/^(в показе|стоп)$/.test(st)) notes.push('Статус у таблиці: ' + r[11].trim())
    const daily = budgetVal(r[12]), total = budgetVal(r[13])
    const bnotes = [daily.note && 'Добовий: ' + daily.note, total.note && 'Загальний: ' + total.note].filter(Boolean)
    const rate = plainNum(r[15])
    if (str(r[15]) && rate === null && !r[15].trim().startsWith('#')) notes.push('Ставка: ' + str(r[15]))
    const extra = r.slice(18).map(x => str(x)).filter(x => x && !x.startsWith('#')) as string[]
    notes.push(...extra)
    const creo = str(r[14])
    const k = str(r[10])
    const adName = k && !k.startsWith('#') && k.includes('/') && !k.includes('30.12.1899')
      ? k
      : [str(r[8]), ev ? iso(ev)!.split('-').reverse().join('.') : null, name, time].filter(Boolean).join(' / ')
    const launched = /в показ/.test(st) || (/^стоп/.test(st) && !!start)
    out.push({
      row_no: i + 1, source, year: (task ?? start ?? ev ?? new Date()).getUTCFullYear(),
      campaign_type: str(r[1]), task_date: iso(task), start_date: iso(start), event_date: iso(ev),
      event_name: name, city: str(r[8]), event_url: url,
      event_time: time, event_time_source: time ? 'sheet' : null,
      status: /в показ/.test(st) ? 'в показе' : 'стоп',
      daily_budget: daily.n, total_budget: total.n, budget_note: bnotes.join('\n') || null,
      creative_link: creo && /^https?:\/\//.test(creo) ? creo : null,
      brief: str(r[17]), note: notes.join('\n') || null,
      is_launched: launched, is_reported: false,
      pay_rate: rate, ...payText(r[16], ev ?? start ?? anchor),
      _ad_name: adName,
    })
  })
  return out
}

function parseSheet(s: Pick<Sheet, 'format' | 'source'>, raw: string[][]): L[] {
  if (s.format === 'eu_region') return regionRows(raw, s.source)
  const rows = raw.map(s.format === 'ua_main' ? mainRow : teatrRow).filter(Boolean) as L[]
  return rows.map(r => ({ ...r, source: s.source }))
}

// ───────── Групи Meta за назвою ─────────
type AdsetRef = { id: string; name: string; account: string }
/** Назва групи без «— Копия», лапок і з однаковим записом часу: «Wien / 05.02.2027 / Мастер и Маргарита / 19:30». */
function normName(x: string) {
  return x.normalize('NFC').toLowerCase()
    .replace(/\s*[—–-]?\s*(копия|копія|copy)(\s*\d+)?\s*$/i, '')
    .replace(/[«»"“”„']/g, '')
    .replace(/(\d{1,2})[-.](\d{2})\s*$/, '$1:$2')
    .replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').trim()
}
const noTime = (n: string) => n.replace(/ \/ \d{1,2}:\d{2}$/, '')
/** М'який ключ: без часу й без слів «вистава», «спектакль», «концерт» перед назвою. */
const loose = (n: string) => noTime(n).replace(/(^| \/ )(вистава|спектакль|концерт|танцювальна вистава) /g, '$1').replace(/\s+/g, ' ').trim()

/** Усі групи активних кабінетів (назва → групи); помилку повертаємо, а не кидаємо — імпорт іде й без груп. */
// deno-lint-ignore no-explicit-any
async function adsetIndex(admin: any): Promise<AdsetIdx> {
  const full = new Map<string, AdsetRef[]>(), short = new Map<string, AdsetRef[]>(), soft = new Map<string, AdsetRef[]>()
  const token = Deno.env.get('META_ACCESS_TOKEN')
  if (!token) return { full, short, soft, total: 0, error: 'немає токена Meta' }
  const { data: accs } = await admin.from('ad_accounts').select('id').eq('active', true)
  let total = 0
  const errors: string[] = []
  const statuses = ['ACTIVE', 'PAUSED', 'ARCHIVED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW', 'DISAPPROVED', 'PREAPPROVED', 'PENDING_BILLING_INFO']
  for (const a of (accs ?? []) as { id: string }[]) {
    let next: string | null = `${GRAPH}/act_${a.id}/adsets?${new URLSearchParams({
      fields: 'id,name', limit: '500', access_token: token,
      filtering: JSON.stringify([{ field: 'effective_status', operator: 'IN', value: statuses }]),
    })}`
    for (let page = 0; next && page < 40; page++) {
      const res: Response | null = await fetch(next, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
      // deno-lint-ignore no-explicit-any
      const j: any = res ? await res.json().catch(() => null) : null
      if (!res?.ok || !j?.data) { errors.push(`act_${a.id}: ${j?.error?.message ?? 'Meta не відповідає'}`); break }
      for (const x of j.data as { id: string; name: string }[]) {
        const ref = { id: x.id, name: x.name, account: a.id }
        const n = normName(x.name)
        full.set(n, [...(full.get(n) ?? []), ref])
        short.set(noTime(n), [...(short.get(noTime(n)) ?? []), ref])
        soft.set(loose(n), [...(soft.get(loose(n)) ?? []), ref])
        total++
      }
      next = j.paging?.next ?? null
    }
  }
  return { full, short, soft, total, error: errors.length ? errors.join('; ') : null }
}
type AdsetIdx = { full: Map<string, AdsetRef[]>; short: Map<string, AdsetRef[]>; soft: Map<string, AdsetRef[]>; total: number; error: string | null }
/** Кандидати на групу для назви з таблиці на рівні level: 0 — точний збіг, 1 — без часу, 2 — м'який; новіші групи спершу. */
function adsetCandidates(idx: AdsetIdx, name: string, level: 0 | 1 | 2): AdsetRef[] {
  const n = normName(name)
  const c = level === 0 ? idx.full.get(n) : level === 1 ? idx.short.get(noTime(n)) : idx.soft.get(loose(n))
  return [...(c ?? [])].sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
}
const anyCandidate = (idx: AdsetIdx, name: string) => ([0, 1, 2] as const).some(l => adsetCandidates(idx, name, l).length)

// Поля, які дозаповнюємо в наявних запусках, якщо в базі вони порожні
// (поля, яких формат таблиці не має, пропускаються: напр. час події й оплата — лише в європейській)
const FILL = ['campaign_type', 'task_date', 'start_date', 'event_date', 'event_name', 'city', 'event_url', 'adset_id',
  'daily_budget', 'total_budget', 'creative_link', 'brief', 'ad_text', 'headline', 'event_time',
  'pay_rate', 'pay_status', 'pay_invoice', 'pay_invoiced_at', 'pay_paid_at'] as const
// Поля, які перезаписуємо з таблиці в режимі overwrite_from
const OVERWRITE = [...FILL, 'budget_note'] as const
const NUMERIC = new Set(['daily_budget', 'total_budget', 'pay_rate'])
/** Значення однакові? Числа порівнюємо як числа, текст — без пробілів по краях. */
function same(f: string, a: unknown, b: unknown) {
  if (a === null || a === undefined || a === '') return b === null || b === undefined || b === ''
  if (b === null || b === undefined || b === '') return false
  if (NUMERIC.has(f)) return Number(a) === Number(b)
  return String(a).replace(/\r\n/g, '\n').trim() === String(b).replace(/\r\n/g, '\n').trim()
}

async function fetchSheet(s: Pick<Sheet, 'id' | 'gid'>): Promise<string[][]> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${s.id}/export?format=csv&gid=${s.gid}`, {
    redirect: 'follow', signal: AbortSignal.timeout(40_000),
  })
  const type = res.headers.get('content-type') ?? ''
  if (!res.ok || !type.includes('text/csv')) {
    await res.body?.cancel()
    throw new Error(res.status === 404 ? 'таблицю не знайдено' : 'немає доступу')
  }
  return parseCsv(await res.text()).slice(1)
}

Deno.serve(async req => {
  const started = Date.now()
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const body = await req.json().catch(() => ({}))
  const cronToken = req.headers.get('x-cron-token')
  let caller: { id: string; email?: string } | null = null
  let me: { role: string; email: string | null; access_years?: number[] | null; access_launches?: string[] | null } | null = null
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ error: 'Невірний токен' }, 401)
    const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }))
    if (body?.cron === true && body?.force !== true && hour !== 9) return json({ ok: true, skipped: true, reason: `у Києві ${hour}:00, синхронізація о 9:00` })
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    caller = authData?.user ?? null
    if (!caller) return json({ error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role, email, access_years, access_launches').eq('user_id', caller.id).maybeSingle()
    me = m
    if (me?.role !== 'owner' && me?.role !== 'editor') return json({ error: 'Синхронізувати можуть власник і редактори' }, 403)
    if (limited(me)) return json({ error: 'Учасники з обмеженим доступом до запусків не можуть оновлювати дані всього простору' }, 403)
  }
  // Перевірка таблиці з «Налаштувань»: прочитати й розібрати, нічого не записуючи
  if (body?.check_sheet) {
    if (!cronToken && me?.role !== 'owner') return json({ error: 'Перевіряти таблиці може лише власник' }, 403)
    const sh = validSheet({ ...body.check_sheet, source: body.check_sheet.source || 'check' })
    if (!sh) return json({ ok: false, error: 'Невірне посилання або формат таблиці' })
    let raw: string[][]
    try { raw = await fetchSheet(sh) } catch (e) { return json({ ok: false, error: `Таблиця: ${(e as Error).message}. Відкрийте доступ «Усі, хто має посилання — читач».` }) }
    const rows = parseSheet(sh, raw)
    let matched = 0, launched = 0, adsetsTotal = 0, adsetsError: string | null = null
    const unmatched: string[] = []
    if (sh.format === 'eu_region') {
      const idx = await adsetIndex(admin)
      adsetsTotal = idx.total
      adsetsError = idx.error
      for (const r of rows) {
        if (!r.is_launched) continue
        launched++
        if (anyCandidate(idx, r._ad_name as string)) matched++
        else if (unmatched.length < 15) unmatched.push(r._ad_name as string)
      }
    }
    const years: Record<string, number> = {}
    for (const r of rows) years[String(r.year)] = (years[String(r.year)] ?? 0) + 1
    const pick = (r: L) => { const { _ad_name, ...x } = r; return { ...x, ad_name: _ad_name ?? null } }
    return json({
      ok: true, rows: rows.length, years, last: rows.slice(-5).map(pick), first: rows.slice(0, 3).map(pick),
      paid: rows.filter(r => r.pay_status === 'paid').length, invoiced: rows.filter(r => r.pay_status === 'invoiced').length,
      ...(sh.format === 'eu_region' ? { launched, adsets_matched: matched, adsets_total: adsetsTotal, adsets_error: adsetsError, unmatched } : {}),
    })
  }
  const dry = body?.dry_run === true // перевірка без запису
  // Які поля перезаписувати (за замовчуванням — усі з OVERWRITE)
  const overwriteFields: readonly string[] = Array.isArray(body?.overwrite_fields)
    ? OVERWRITE.filter(f => (body.overwrite_fields as unknown[]).includes(f))
    : OVERWRITE
  const isCron = !!cronToken && body?.cron === true
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })
  const overwriteFrom = typeof body?.overwrite_from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.overwrite_from)
    ? body.overwrite_from as string
    : isCron ? new Date(Date.parse(today) - CRON_OVERWRITE_DAYS * DAY).toISOString().slice(0, 10) : null
  const fillFrom = new Date(Date.parse(today) - FILL_DAYS * DAY).toISOString().slice(0, 10)

  // Що вже є в базі (з пагінацією: PostgREST віддає до 1000 рядків за раз)
  const SHEETS = await loadSheets(admin)
  const existing: L[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from('launches')
      .select('id, row_no, source, adset_id, event_url, event_date, budget_note, ' + FILL.join(', '))
      .range(from, from + 999)
    if (error) return json({ error: error.message }, 500)
    existing.push(...(data as unknown as L[]))
    if (!data || data.length < 1000) break
  }
  const adsets = new Set(existing.map(l => l.adset_id).filter(Boolean) as string[])
  const urlDates = new Set(existing.filter(l => l.event_url && l.event_date).map(l => `${l.event_url}|${l.event_date}`))

  // Видалені в застосунку рядки таблиць не повертаємо
  const { data: deleted } = await admin.from('activity_log').select('details').eq('action', 'launch.delete').limit(5000)
  const deletedKeys = new Set((deleted ?? []).map(d => {
    const row = (d.details as { row?: { source?: string; row_no?: number } } | null)?.row
    return row?.source ? `${row.source}|${row.row_no}` : ''
  }))
  // Для європейської таблиці (зіставлення за змістом) — посилання, дата події й місто видаленого запуску
  const deletedContent = new Set((deleted ?? []).map(d => {
    const row = (d.details as { row?: Record<string, unknown> } | null)?.row
    return row?.source ? contentKey(row.source, row) : ''
  }))

  // Поля, змінені вручну в застосунку: id запуску -> назви полів (у режимі перезапису їх не чіпаємо)
  const appEdits = new Map<number, Set<string>>()
  if (overwriteFrom) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from('activity_log').select('launch_id, details')
        .eq('action', 'launch.update').not('launch_id', 'is', null).range(from, from + 999)
      if (error) return json({ error: error.message }, 500)
      for (const a of data ?? []) {
        const ch = (a.details as { changes?: Record<string, unknown> } | null)?.changes ?? {}
        const set = appEdits.get(a.launch_id as number) ?? new Set<string>()
        for (const k of Object.keys(ch)) set.add(k)
        appEdits.set(a.launch_id as number, set)
      }
      if (!data || data.length < 1000) break
    }
  }
  const keptAppEdits: { id: number; row_no: number; source: string; event_name: unknown; field: string; app: unknown; sheet: unknown }[] = []

  const sheets: Record<string, unknown>[] = []
  // Групи Meta за назвою — лише для таблиць без колонки ID групи (європейська)
  const needIdx = SHEETS.some(s => s.format === 'eu_region')
  const idx = needIdx ? await adsetIndex(admin) : null
  // Хто вже займає групу: id групи → id запуску
  const adsetOwner = new Map(existing.filter(l => l.adset_id).map(l => [l.adset_id as string, `id:${l.id}`]))
  const newAdsetAccounts: { adset_id: string; account_id: string }[] = []
  const added: { row_no: number; source: string; event_name: unknown; city: unknown; event_date: unknown }[] = []
  const filled: { id: number; row_no: number; source: string; event_name: unknown; city: unknown; fields: string[] }[] = []
  type Diff = Record<string, { from: unknown; to: unknown }>
  const overwritten: { id: number; row_no: number; source: string; event_name: unknown; city: unknown; event_date: unknown; changes: Diff }[] = []
  const blankInSheet: { id: number; row_no: number; source: string; event_name: unknown; fields: string[] }[] = []
  const now = new Date().toISOString()

  for (const s of SHEETS) {
    let raw: string[][]
    try { raw = await fetchSheet(s) } catch (e) {
      sheets.push({ key: s.key, label: s.label, url: sheetUrl(s), ok: false, error: (e as Error).message, added: 0, filled: 0 })
      continue
    }
    const rows = parseSheet(s, raw)
    const db = existing.filter(l => l.source === s.source)
    const byContent = s.format === 'eu_region'
    // Європейська таблиця — зіставлення за посиланням і датою; інші — за № рядка (у них № стоїть у таблиці)
    const match = byContent ? matchByContent(rows, db) : null
    const mine = new Map(db.map(l => [l.row_no, l]))
    const curOf = (r: L) => (match ? match.get(r) : mine.get(r.row_no))
    // Європейська таблиця: групу Meta шукаємо за назвою з колонки K (вільну або вже прив'язану до цього ж запуску)
    let matchedAdsets = 0
    if (s.format === 'eu_region' && idx) {
      for (const r of rows) { const cur = curOf(r); if (cur?.adset_id) r.adset_id = cur.adset_id }
      // Спершу точні збіги для всіх рядків, потім без часу, потім м'які — щоб старий рядок-дублікат не забрав групу в точного
      for (const level of [0, 1, 2] as const) {
        for (const r of rows) {
          if (r.adset_id) continue
          const cur = curOf(r)
          const key = cur ? `id:${cur.id}` : `new:${s.source}|${r.row_no}`
          const c = adsetCandidates(idx, r._ad_name as string, level).find(a => !adsetOwner.has(a.id) || adsetOwner.get(a.id) === key)
          if (!c) continue
          r.adset_id = c.id
          r.is_launched = true
          adsetOwner.set(c.id, key)
          newAdsetAccounts.push({ adset_id: c.id, account_id: c.account })
          matchedAdsets++
        }
      }
    }
    for (const r of rows) delete r._ad_name
    const maxNo = Math.max(0, ...mine.keys())
    const toInsert: L[] = []
    let dupSkipped = 0
    const fills: { id: number; patch: Record<string, unknown>; over?: boolean }[] = []
    // Рядок переїхав у таблиці — оновлюємо № запуску (лише європейська, де № = позиція рядка)
    const moves: { id: number; from: number; to: number; event_name: unknown; city: unknown }[] = []

    for (const r of rows) {
      const cur = curOf(r)
      if (cur && byContent && cur.row_no !== r.row_no) moves.push({ id: cur.id as number, from: cur.row_no, to: r.row_no, event_name: r.event_name, city: r.city })
      if (!cur) {
        if (byContent ? deletedContent.has(contentKey(s.source, r)) : r.row_no <= maxNo - NEW_WINDOW || deletedKeys.has(`${s.source}|${r.row_no}`)) continue
        const aid = r.adset_id as string | null
        // Дублікат: група вже в іншому запуску; для таблиць із № — ще й та сама подія вже є (у європейській однакові рядки допустимі)
        if ((aid && adsets.has(aid)) || (!byContent && !aid && r.event_url && r.event_date && urlDates.has(`${r.event_url}|${r.event_date}`))) {
          dupSkipped++
          continue
        }
        toInsert.push(r)
        if (aid) adsets.add(aid)
        continue
      }
      // Перезапис із таблиці: дата старту РК (з таблиці або бази) від overwriteFrom; без старту — дата події
      const startKey = (r.start_date ?? cur.start_date ?? null) as string | null
      const eventKey = (r.event_date ?? cur.event_date ?? null) as string | null
      if (overwriteFrom && (startKey ? startKey >= overwriteFrom : (eventKey ?? '') >= overwriteFrom)) {
        const patch: Record<string, unknown> = {}
        const diff: Diff = {}
        const blank: string[] = []
        for (const f of overwriteFields) {
          if (r[f] === undefined) continue // поля немає в цій таблиці
          if (r[f] === null) { if (!same(f, cur[f], null) && f !== 'headline' && f !== 'budget_note') blank.push(f); continue }
          if (same(f, cur[f], r[f])) continue
          if (appEdits.get(cur.id as number)?.has(f)) {
            keptAppEdits.push({ id: cur.id as number, row_no: cur.row_no, source: s.source, event_name: cur.event_name, field: f, app: cur[f] ?? null, sheet: r[f] })
            continue
          }
          if (f === 'adset_id' && adsets.has(r[f] as string)) continue // група вже в іншому запуску
          patch[f] = r[f]
          diff[f] = { from: cur[f] ?? null, to: r[f] }
        }
        if (patch.adset_id) { patch.is_launched = true; adsets.add(patch.adset_id as string) }
        if (patch.event_time) patch.event_time_source = 'sheet'
        if (Object.keys(diff).length) {
          fills.push({ id: cur.id as number, patch, over: true })
          overwritten.push({ id: cur.id as number, row_no: cur.row_no, source: s.source, event_name: cur.event_name, city: cur.city, event_date: cur.event_date, changes: diff })
        }
        if (blank.length) blankInSheet.push({ id: cur.id as number, row_no: cur.row_no, source: s.source, event_name: cur.event_name, fields: blank })
        continue
      }
      if (!cur.event_date || (cur.event_date as string) < fillFrom) continue
      const patch: Record<string, unknown> = {}
      for (const f of FILL) {
        if ((cur[f] === null || cur[f] === undefined || cur[f] === '') && r[f] !== null && r[f] !== undefined) {
          if (f === 'adset_id' && adsets.has(r[f] as string)) continue
          patch[f] = r[f]
        }
      }
      if (patch.adset_id) { patch.is_launched = true; adsets.add(patch.adset_id as string) }
      if (patch.event_time) patch.event_time_source = 'sheet'
      if (Object.keys(patch).length) fills.push({ id: cur.id as number, patch })
    }

    let insertError: string | null = null
    if (dry) {
      added.push(...toInsert.map(r => ({ row_no: r.row_no, source: s.source, event_name: r.event_name, city: r.city, event_date: r.event_date })))
      for (const f of fills.filter(x => !x.over)) {
        const cur = existing.find(l => l.id === f.id)!
        filled.push({ id: f.id, row_no: cur.row_no, source: s.source, event_name: cur.event_name, city: cur.city, fields: Object.keys(f.patch) })
      }
    } else if (toInsert.length) {
      // Кабінет знайдених груп — до вставки, щоб тригер одразу проставив ad_account_id
      if (newAdsetAccounts.length) await admin.from('adset_accounts').upsert(newAdsetAccounts.splice(0), { onConflict: 'adset_id' })
      const { data, error } = await admin.from('launches').insert(toInsert).select('row_no, source, event_name, city, event_date')
      if (error) insertError = error.message
      else added.push(...(data ?? []))
    }
    if (!dry && newAdsetAccounts.length) await admin.from('adset_accounts').upsert(newAdsetAccounts.splice(0), { onConflict: 'adset_id' })
    let moveCount = 0
    for (const m of dry ? [] : moves) {
      const { error } = await admin.from('launches').update({ row_no: m.to }).eq('id', m.id)
      if (error) console.error('move', m.id, error.message)
      else moveCount++
    }
    // У базі, але немає в таблиці (рядок видалили з таблиці) — не видаляємо, лише показуємо
    const matched = new Set(match?.values() ?? [])
    const notInSheet = match ? db.filter(c => !matched.has(c)).map(c => ({ id: c.id, row_no: c.row_no, event_name: c.event_name, city: c.city, event_date: c.event_date })) : []
    let fillCount = 0
    let overCount = 0
    for (const f of dry ? [] : fills) {
      const { error } = await admin.from('launches').update({ ...f.patch, updated_at: now }).eq('id', f.id)
      if (error) { console.error('fill', f.id, error.message); continue }
      if (f.over) { overCount++; continue }
      fillCount++
      const cur = existing.find(l => l.id === f.id)!
      filled.push({ id: f.id, row_no: cur.row_no, source: s.source, event_name: cur.event_name ?? f.patch.event_name, city: cur.city ?? f.patch.city, fields: Object.keys(f.patch).filter(k => k !== 'is_launched') })
    }
    sheets.push({
      key: s.key, label: s.label, url: sheetUrl(s), ok: !insertError, error: insertError,
      ...(s.format === 'eu_region' ? {
        adsets_matched: matchedAdsets, adsets_error: idx?.error ?? null,
        moved: dry ? moves.length : moveCount, moves: moves.slice(0, 100),
        not_in_sheet_count: notInSheet.length, not_in_sheet: notInSheet.slice(0, 100),
      } : {}),
      rows: rows.length, last_row: Math.max(0, ...rows.map(r => r.row_no)),
      added: insertError ? 0 : toInsert.length, filled: dry ? fills.filter(x => !x.over).length : fillCount, duplicates: dupSkipped,
      ...(overwriteFrom ? { overwritten: dry ? fills.filter(x => x.over).length : overCount } : {}),
    })
  }

  const report = {
    dry_run: dry, mode: isCron ? 'cron' : cronToken ? 'service' : 'manual', sheets, added, filled, synced_at: now, ms: Date.now() - started,
    ...(overwriteFrom ? { overwrite_from: overwriteFrom, overwritten, overwritten_count: overwritten.length, blank_in_sheet: blankInSheet, kept_app_edits: keptAppEdits } : {}),
  }
  console.log('sync-sheets', JSON.stringify({ ms: report.ms, sheets }))
  if (dry) return json(report)
  const { error: logErr } = await admin.from('activity_log').insert({
    user_id: caller?.id ?? null,
    actor_email: caller ? me?.email ?? caller.email : isCron ? 'Автоматично · щодня о 9:00' : 'Сервісне оновлення',
    action: 'sheets.sync',
    details: {
      ...report, added: added.slice(0, 200), filled: filled.slice(0, 200), added_count: added.length, filled_count: filled.length,
      ...(overwriteFrom ? { overwritten: overwritten.slice(0, 300), blank_in_sheet: blankInSheet.slice(0, 100) } : {}),
    },
  })
  if (logErr) console.error('activity_log', logErr.message)
  return json(report)
})
