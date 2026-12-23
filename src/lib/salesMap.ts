// Дані для «Мапи продажів і реклами»: продажі квитків і витрати на рекламу по містах і регіонах.
//
// Продажі беруться з рядків звіту продажів (tickets_detail.sessions): кожен сеанс має своє місто, тож тур
// розкладається по містах. Квитки однієї події рахуються один раз, хоч би скільки запусків на неї було.
// Витрати запуску діляться між містами його сеансів пропорційно квиткам; без звіту продажів — ідуть на
// місто запуску. Тури без звіту, каталоги й загальна реклама («Україна») — у кошик «Без прив’язки до міста».
import type { Launch } from '../types'
import type { CityHit } from './geo/match'
import { budgetCategory, type BudgetCategory } from './budget'
import { convert, displayCurrency } from './money'
import { eventKey, soldOf, reservedOf } from './tickets'
import { metaShort } from './metaStatus'
import { launchNo } from './format'

export type Metric = 'spend' | 'sold' | 'revenue' | 'roas' | 'cpt' | 'launches' | 'events'

export const METRICS: { key: Metric; label: string; short: string; ratio?: boolean; lowerBetter?: boolean }[] = [
  { key: 'spend', label: 'Витрати на рекламу', short: 'Витрати' },
  { key: 'sold', label: 'Продано квитків', short: 'Квитки' },
  { key: 'revenue', label: 'Виручка з квитків', short: 'Виручка' },
  // Не ROAS Meta і не атрибуція міста: виручка зі звітів Karabas ділиться лише на витрати тих частин, де є продажі
  // (витрати туру розподілено між містами пропорційно квиткам). ROAS Meta за GA4 — у вкладці «Аналітика».
  { key: 'roas', label: 'Виручка / витрати подій із продажами', short: 'Виручка / витрати', ratio: true },
  { key: 'cpt', label: 'Реклама на 1 проданий квиток', short: 'На квиток', ratio: true, lowerBetter: true },
  { key: 'launches', label: 'Запусків РК', short: 'Запуски' },
  { key: 'events', label: 'Подій з продажами', short: 'Події' },
]

/** Частина запуску, що припадає на одне місто. */
export interface Part {
  launch: Launch
  /** Сире значення міста (з сеансу або запуску) */
  cityRaw: string
  hit: CityHit | null
  date: string | null
  organizers: string[]
  /** Квитки цієї частини (null — немає звіту продажів) */
  sold: number | null
  reserved: number
  /** Виручка у валюті показу (null — немає звіту або курсу) */
  revenue: number | null
  /** Валюта звіту, для якої немає курсу НБУ (виручку не пораховано) */
  noRate?: string
  /** Частка витрат запуску (у валюті показу) */
  spend: number
  /** Ключ продажів події в місті — для обліку квитків один раз */
  salesKey: string | null
}

const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0)

/** Розкласти запуск на частини по містах. */
export function launchParts(l: Launch, match: (c: string | null | undefined) => CityHit | null): Part[] {
  const spent = l.spent_usd ?? 0
  const det = l.tickets_detail
  const sessions = det?.sessions ?? []
  const cur = det?.currency || 'UAH'
  const disp = displayCurrency()
  if (l.tickets_sold != null && sessions.length) {
    const ek = eventKey(l)
    const byCity = new Map<string, { city: string; qty: number; sold: number; reserved: number; sum: number; date: string | null; orgs: Set<string>; n: number }>()
    for (const s of sessions) {
      const city = (s.city || l.city || '').trim()
      const k = city.toLowerCase()
      const g = byCity.get(k) ?? { city, qty: 0, sold: 0, reserved: 0, sum: 0, date: null, orgs: new Set<string>(), n: 0 }
      g.qty += num(s.qty)
      g.sold += num(s.sold)
      g.reserved += num(s.reserved)
      g.sum += num(s.sum)
      g.n++
      if (s.date && (!g.date || s.date < g.date)) g.date = s.date
      if (s.organizer) g.orgs.add(s.organizer)
      byCity.set(k, g)
    }
    const totalQty = [...byCity.values()].reduce((a, g) => a + g.qty, 0)
    const totalN = sessions.length
    return [...byCity.values()].map(g => {
      const share = totalQty > 0 ? g.qty / totalQty : g.n / totalN
      const rev = convert(g.sum, cur, g.date ?? l.event_date, disp)
      return {
        launch: l,
        cityRaw: g.city,
        hit: match(g.city),
        date: g.date ?? l.event_date,
        organizers: [...g.orgs],
        sold: g.sold,
        reserved: g.reserved,
        revenue: isNaN(rev) ? null : rev,
        ...(isNaN(rev) && g.sum ? { noRate: cur } : {}),
        spend: spent * share,
        salesKey: ek + '@' + g.city.toLowerCase(),
      }
    })
  }
  const sold = soldOf(l)
  let revenue: number | null = null
  let noRate: string | undefined
  if (sold != null && det?.sum != null) {
    const r = convert(num(det.sum), cur, l.event_date, disp)
    revenue = isNaN(r) ? null : r
    if (isNaN(r) && num(det.sum)) noRate = cur
  }
  return [{
    launch: l,
    cityRaw: l.city ?? '',
    hit: match(l.city),
    date: l.event_date,
    organizers: [],
    sold,
    reserved: reservedOf(l),
    revenue,
    ...(noRate ? { noRate } : {}),
    spend: spent,
    salesKey: sold != null ? eventKey(l) + '@' + (l.city ?? '').toLowerCase() : null,
  }]
}

export interface Agg {
  key: string
  label: string
  spend: number
  sold: number
  reserved: number
  revenue: number
  /** Витрати лише тих частин, де є продажі — база для «реклама на квиток» і ROAS */
  salesSpend: number
  launches: number
  events: number
  /** Є хоч одна частина зі звітом продажів */
  hasSales: boolean
}

export function emptyAgg(key: string, label: string): Agg {
  return { key, label, spend: 0, sold: 0, reserved: 0, revenue: 0, salesSpend: 0, launches: 0, events: 0, hasSales: false }
}

/** Значення метрики; null — порахувати не можна (немає продажів чи витрат). */
export function metricValue(a: Agg, m: Metric): number | null {
  switch (m) {
    case 'spend': return a.spend
    case 'sold': return a.sold
    case 'revenue': return a.revenue
    case 'launches': return a.launches
    case 'events': return a.events
    case 'roas': return a.salesSpend > 0 && a.hasSales ? a.revenue / a.salesSpend : null
    case 'cpt': return a.sold > 0 ? a.salesSpend / a.sold : null
  }
}

/** Скласти частини в підсумки за ключем (місто, регіон, усе разом). */
export function aggregate(parts: Part[], keyOf: (p: Part) => { key: string; label: string } | null): Map<string, Agg> {
  const out = new Map<string, Agg>()
  const launchSeen = new Map<string, Set<number>>()
  const salesSeen = new Map<string, Map<string, { sold: number; reserved: number; revenue: number }>>()
  const spendBySales = new Map<string, Map<string, number>>()
  for (const p of parts) {
    const k = keyOf(p)
    if (!k) continue
    let a = out.get(k.key)
    if (!a) out.set(k.key, (a = emptyAgg(k.key, k.label)))
    a.spend += p.spend
    let ls = launchSeen.get(k.key)
    if (!ls) launchSeen.set(k.key, (ls = new Set()))
    ls.add(p.launch.id)
    if (p.sold != null && p.salesKey) {
      a.hasSales = true
      let ss = salesSeen.get(k.key)
      if (!ss) salesSeen.set(k.key, (ss = new Map()))
      // Запуски однієї події оновлювалися в різний час — беремо найбільші (найсвіжіші) цифри
      const prev = ss.get(p.salesKey)
      ss.set(p.salesKey, {
        sold: Math.max(prev?.sold ?? 0, p.sold),
        reserved: Math.max(prev?.reserved ?? 0, p.reserved),
        revenue: Math.max(prev?.revenue ?? 0, p.revenue ?? 0),
      })
      let sp = spendBySales.get(k.key)
      if (!sp) spendBySales.set(k.key, (sp = new Map()))
      sp.set(p.salesKey, (sp.get(p.salesKey) ?? 0) + p.spend)
    }
  }
  for (const [key, a] of out) {
    a.launches = launchSeen.get(key)?.size ?? 0
    const ss = salesSeen.get(key)
    if (ss) {
      for (const [sk, v] of ss) {
        a.sold += v.sold
        a.reserved += v.reserved
        a.revenue += v.revenue
        if (v.sold > 0) a.events++
        // Витрати подій, де продано хоч один квиток
        if (v.sold > 0) a.salesSpend += spendBySales.get(key)?.get(sk) ?? 0
      }
    }
  }
  return out
}

// ---- фільтр ----

export interface MapFilter {
  metric: Metric
  period: string // '' | 'y:2026' | 'last30' | 'last90' | 'future' | 'past' | 'custom'
  from: string
  to: string
  budget: BudgetCategory[]
  types: string[]
  statuses: string[]
  meta: string[]
  organizers: string[]
  regions: string[]
  cities: string[]
  /** Назви подій */
  events: string[]
  q: string
  onlySales: boolean
  onlySpend: boolean
}

export const EMPTY_FILTER: MapFilter = {
  metric: 'spend', period: '', from: '', to: '', budget: [], types: [], statuses: [], meta: [], organizers: [], regions: [], cities: [], events: [], q: '', onlySales: false, onlySpend: false,
}

const iso = (d: Date) => d.toISOString().slice(0, 10)

/** Межі періоду [from, to] (включно); порожні — без межі. */
export function periodRange(f: MapFilter, today = new Date()): [string, string] {
  const t = iso(today)
  if (f.period.startsWith('y:')) { const y = f.period.slice(2); return [`${y}-01-01`, `${y}-12-31`] }
  if (f.period.startsWith('m:')) { const m = f.period.slice(2); return [`${m}-01`, `${m}-31`] }
  const back = (days: number) => iso(new Date(today.getTime() - days * 864e5))
  switch (f.period) {
    case 'last30': return [back(30), t]
    case 'last90': return [back(90), t]
    case 'future': return [t, '']
    case 'past': return ['', back(1)]
    case 'custom': return [f.from, f.to]
    default: return ['', '']
  }
}

/** Назва події для фільтра: без зайвих пробілів (регістр лишаємо, як у таблиці). */
export const eventName = (l: Launch) => (l.event_name ?? '').replace(/\s+/g, ' ').trim()

export const metaLabel = (l: Launch) => metaShort(l.meta_status)?.label ?? 'Без статусу Meta'

/** Чи проходить запуск фільтри рівня запуску (без дати, міста, регіону, організатора — це рівень частини). */
export function launchPasses(l: Launch, f: MapFilter, terms: string[]): boolean {
  if (f.budget.length && !f.budget.includes(budgetCategory(l.campaign_type))) return false
  if (f.types.length && !f.types.includes(l.campaign_type ?? '')) return false
  if (f.statuses.length && !f.statuses.includes(l.status)) return false
  if (f.meta.length && !f.meta.includes(metaLabel(l))) return false
  if (f.events.length && !f.events.includes(eventName(l))) return false
  if (terms.length) {
    const hay = [launchNo(l), l.event_name, l.venue, l.city, l.campaign_type, l.adset_id].join(' ').toLowerCase()
    if (!terms.every(t => hay.includes(t))) return false
  }
  return true
}

export function partPasses(p: Part, f: MapFilter, range: [string, string]): boolean {
  const [a, b] = range
  if ((a || b) && (!p.date || (a && p.date < a) || (b && p.date > b))) return false
  if (f.organizers.length && !p.organizers.some(o => f.organizers.includes(o))) return false
  if (f.regions.length && !(p.hit?.region && f.regions.includes(p.hit.region))) return false
  if (f.cities.length && !(p.hit && f.cities.includes(p.hit.key))) return false
  if (f.onlySales && !(p.sold != null && p.sold > 0)) return false
  if (f.onlySpend && !(p.spend > 0)) return false
  return true
}

export const filterCount = (f: MapFilter) =>
  [f.period, f.budget.length, f.types.length, f.statuses.length, f.meta.length, f.organizers.length, f.regions.length, f.cities.length, f.events.length, f.q.trim(), f.onlySales, f.onlySpend].filter(Boolean).length
