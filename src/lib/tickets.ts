// Квитки зі звітів продажів Karabas і вартість реклами на квиток.
//
// У звіті є «Продано, шт», «У реалізації, шт» і «Разом, шт» = продано + у реалізації. У launches.tickets_sold
// зберігається «Разом», а розбивка — у tickets_detail. Квитки «у реалізації» ще не продані (видані на реалізацію
// розповсюджувачам / заброньовані), тому вартість реклами рахуємо лише за проданими.
//
// На одну подію буває кілька запусків (різні типи РК). Кожен запуск отримує продажі всієї події, тож у підсумках
// квитки події рахуються один раз, а витрати всіх її запусків додаються.
import type { Launch } from '../types'

type L = Pick<Launch, 'tickets_sold' | 'tickets_detail' | 'event_name' | 'city' | 'event_date' | 'spent_usd'>

/** Фактично продано квитків на подію (без «у реалізації»); null — події немає у звітах продажів. */
export function soldOf(l: L): number | null {
  if (l.tickets_sold == null) return null
  return l.tickets_detail?.sold ?? l.tickets_sold
}

type C = Pick<Launch, 'tickets_sold' | 'tickets_detail' | 'hall_capacity' | 'event_time' | 'venue'>

/** Кількість показів у залі: різні (дата, час) серед сеансів звіту продажів; без звіту — часи в «Час події». Мінімум 1.
 *  Для туру з кількома залами («dd.mm Місто — Зал; …») ємність уже сумарна, тож покази не множимо. */
export function showsOf(l: Pick<Launch, 'tickets_detail' | 'event_time' | 'venue'>): number {
  if (l.venue?.includes('; ')) return 1
  const s = l.tickets_detail?.sessions
  // Показ — дата + час. Рядки без часу (кілька категорій чи організаторів одного показу) — один показ на дату
  if (s?.length) return Math.max(1, new Set(s.map(x => `${x.date}|${x.time ?? ''}`)).size)
  const times = new Set((l.event_time ?? '').split(',').map(t => t.trim()).filter(t => /^\d{2}:\d{2}$/.test(t)))
  return Math.max(1, times.size)
}

/** Місць на всі покази: ємність залу × кількість показів; null — ємність невідома. */
export function capacityOf(l: Pick<Launch, 'tickets_detail' | 'event_time' | 'venue' | 'hall_capacity'>): number | null {
  return l.hall_capacity ? l.hall_capacity * showsOf(l) : null
}

/** Частка проданих квитків від місць на всі покази (0..1+); null — немає продажів або ємності. */
export function fillOf(l: C): number | null {
  const sold = soldOf(l as unknown as L)
  const cap = capacityOf(l)
  return sold != null && cap ? sold / cap : null
}

/** 0.574 → «57%», 0.004 → «<1%». */
export const fmtPct = (x: number) => (x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`)

/** Квитки «у реалізації» (ще не продані). */
export function reservedOf(l: L): number {
  if (l.tickets_sold == null) return 0
  return l.tickets_detail?.reserved ?? 0
}

/** Ключ події: ті самі рядки (сеанси) звіту продажів; без розбивки — назва · місто · дата. */
export function eventKey(l: L): string {
  const s = l.tickets_detail?.sessions
  if (s?.length) return 's:' + s.map(x => `${x.session}|${x.organizer}`).sort().join('§')
  return 'e:' + [(l.event_name ?? '').trim().toLowerCase(), l.city ?? '', l.event_date ?? ''].join('|')
}

export interface EventSales {
  /** Запусків цієї події з даними продажів */
  launches: number
  sold: number
  reserved: number
  /** «Разом, шт» у звіті */
  total: number
  /** Витрати всіх запусків події (у валюті показу) */
  spent: number
}

/** Продажі по подіях: квитки — один раз на подію, витрати — сума всіх її запусків. */
export function salesByEvent(rows: L[]): Map<string, EventSales> {
  const out = new Map<string, EventSales>()
  for (const r of rows) {
    if (r.tickets_sold == null) continue
    const k = eventKey(r)
    const e = out.get(k) ?? { launches: 0, sold: 0, reserved: 0, total: 0, spent: 0 }
    e.launches++
    // Запуски однієї події могли оновитися в різний час — беремо найсвіжіші (найбільші) цифри
    e.sold = Math.max(e.sold, soldOf(r) ?? 0)
    e.reserved = Math.max(e.reserved, reservedOf(r))
    e.total = Math.max(e.total, r.tickets_sold)
    e.spent += r.spent_usd ?? 0
    out.set(k, e)
  }
  return out
}

export interface TicketTotals {
  /** Подій з даними продажів */
  events: number
  /** Запусків з даними продажів */
  launches: number
  sold: number
  reserved: number
  total: number
  /** Витрати запусків подій, де продано хоч один квиток — база для «реклама на квиток» */
  ticketSpent: number
  /** Реклама на 1 проданий квиток (у валюті показу) */
  perTicket: number | null
}

export function ticketTotals(rows: L[]): TicketTotals {
  const t: TicketTotals = { events: 0, launches: 0, sold: 0, reserved: 0, total: 0, ticketSpent: 0, perTicket: null }
  for (const e of salesByEvent(rows).values()) {
    t.events++
    t.launches += e.launches
    t.sold += e.sold
    t.reserved += e.reserved
    t.total += e.total
    if (e.sold > 0) t.ticketSpent += e.spent
  }
  t.perTicket = t.sold ? t.ticketSpent / t.sold : null
  return t
}

/** Реклама на 1 проданий квиток для події цього запуску (витрати всіх запусків події з rows). */
export function eventPerTicket(l: L, byEvent: Map<string, EventSales>): { perTicket: number | null; event: EventSales | null } {
  if (l.tickets_sold == null) return { perTicket: null, event: null }
  const e = byEvent.get(eventKey(l)) ?? null
  return { perTicket: e && e.sold && e.spent ? e.spent / e.sold : null, event: e }
}
