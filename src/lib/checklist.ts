import type { Launch } from '../types'
import { kyivDate, metaRunning, metaShort } from './metaStatus'
import { budgetOf } from '../components/InfoBar'
import { fmtDate, fmtMoney } from './format'

/** ok — усе гаразд, warn — бракує даних, bad — розбіжність або помилка, na — ще не стосується */
export type CheckState = 'ok' | 'warn' | 'bad' | 'na'
export type CheckKey = 'date' | 'time' | 'city' | 'venue' | 'url' | 'budget' | 'meta'
export interface Check { key: CheckKey; state: CheckState; text: string }

export const CHECK_COLS: { key: CheckKey; label: string; tip: string }[] = [
  { key: 'date', label: 'Дата', tip: 'Є дата події й дата старту РК, старт не пізніше за подію' },
  { key: 'time', label: 'Час', tip: 'Вказано час початку (сеанси)' },
  { key: 'city', label: 'Місто', tip: 'Вказано місто' },
  { key: 'venue', label: 'Зал', tip: 'Вказано місце проведення і відома ємність залу' },
  { key: 'url', label: 'URL', tip: 'Є коректне посилання на подію' },
  { key: 'budget', label: 'Бюджет', tip: 'Вказано денний або загальний бюджет, немає перевитрати' },
  { key: 'meta', label: 'Meta', tip: 'Є група оголошень, статус у Meta збігається з таблицею, покази не тривають після події' },
]

/** Остання дата події: у турі («18.12 Leipzig — …; 20.12 Hamburg — …») — дата останнього міста. */
function lastDate(r: Launch): string | null {
  if (!r.event_date || !r.venue?.includes('; ')) return r.event_date
  let last = r.event_date
  const y = Number(r.event_date.slice(0, 4))
  for (const m of r.venue.matchAll(/(?:^|; )(\d{2})\.(\d{2}) /g)) {
    let d = `${y}-${m[2]}-${m[1]}`
    if (d < r.event_date) d = `${y + 1}-${m[2]}-${m[1]}`
    if (d > last) last = d
  }
  return last
}

const times = (r: Launch) => (r.event_time ?? '').split(',').map(t => t.trim()).filter(t => /^\d{2}:\d{2}$/.test(t))

/** Автоматичний чекліст запуску: що заповнено, чого бракує і де дані розходяться. */
export function launchChecks(r: Launch, today: string): Check[] {
  const out: Check[] = []
  const planned = !r.is_launched && r.status !== 'в показе'

  // Дата
  if (!r.event_date) out.push({ key: 'date', state: 'bad', text: 'немає дати події' })
  else if (r.start_date && r.start_date > r.event_date) out.push({ key: 'date', state: 'bad', text: `старт РК ${fmtDate(r.start_date, true)} після події ${fmtDate(r.event_date, true)}` })
  else if (!r.start_date) out.push({ key: 'date', state: 'warn', text: `${fmtDate(r.event_date, true)} · немає дати старту РК` })
  else out.push({ key: 'date', state: 'ok', text: fmtDate(r.event_date, true) })

  // Час
  const ts = times(r)
  if (ts.length) out.push({ key: 'time', state: 'ok', text: ts.join(', ') })
  else out.push({ key: 'time', state: r.event_time?.trim() ? 'bad' : 'warn', text: r.event_time?.trim() ? `незрозумілий час «${r.event_time}»` : 'немає часу' })

  // Місто
  out.push(r.city?.trim() ? { key: 'city', state: 'ok', text: r.city.trim() } : { key: 'city', state: 'bad', text: 'немає міста' })

  // Зал
  if (!r.venue?.trim()) out.push({ key: 'venue', state: 'warn', text: 'зал не вказано' })
  else if (!r.hall_capacity) out.push({ key: 'venue', state: 'warn', text: `${r.venue.trim()} · ємність невідома` })
  else out.push({ key: 'venue', state: 'ok', text: r.venue.trim() })

  // Посилання
  const url = r.event_url?.trim()
  if (!url) out.push({ key: 'url', state: 'bad', text: 'немає посилання' })
  else if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)) out.push({ key: 'url', state: 'bad', text: 'посилання некоректне' })
  else out.push({ key: 'url', state: 'ok', text: url.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 40) })

  // Бюджет
  const b = budgetOf(r)
  if (!r.daily_budget && !r.total_budget) out.push({ key: 'budget', state: planned ? 'warn' : 'bad', text: 'бюджет не вказано' })
  else if (b && r.spent_usd != null && r.spent_usd > b.amount * 1.02) out.push({ key: 'budget', state: 'bad', text: `перевитрата: ${fmtMoney(r.spent_usd)} з ${fmtMoney(b.amount)}` })
  else out.push({ key: 'budget', state: 'ok', text: r.total_budget ? `${fmtMoney(r.total_budget)} заг.` : `${fmtMoney(r.daily_budget)}/день` })

  // Meta
  const running = metaRunning(r)
  const short = metaShort(r.meta_status)
  const lastDay = lastDate(r)
  const past = !!lastDay && lastDay < today
  const end = running && r.adset_end ? kyivDate(r.adset_end) : null
  if (!r.adset_id) out.push(planned ? { key: 'meta', state: 'na', text: 'ще не запущено' } : { key: 'meta', state: 'bad', text: 'немає ID групи оголошень' })
  else if (r.meta_status?.startsWith('Не знайдено')) out.push({ key: 'meta', state: 'bad', text: 'групу не знайдено в Meta' })
  else if (r.status === 'в показе' && past) out.push({ key: 'meta', state: 'bad', text: `подія минула, у таблиці ще «в показі»` })
  else if (r.status === 'в показе' && r.meta_status && !running) out.push({ key: 'meta', state: 'bad', text: `у таблиці «в показі», у Meta — ${short?.label ?? 'зупинено'}` })
  else if (r.status !== 'в показе' && running) out.push({ key: 'meta', state: 'bad', text: `у Meta ще ${short?.label ?? 'активна'}, у таблиці «${r.status || 'стоп'}»` })
  else if (end && lastDay && end > lastDay) out.push({ key: 'meta', state: 'bad', text: `покази до ${fmtDate(end, true)} — після події` })
  else if (r.status === 'в показе' && !r.meta_status) out.push({ key: 'meta', state: 'warn', text: 'статус Meta ще не оновлено' })
  else out.push({ key: 'meta', state: 'ok', text: short?.label ?? r.status ?? '' })

  return out
}

export const checkIssues = (cs: Check[]) => cs.filter(c => c.state === 'bad' || c.state === 'warn')
export const checkBad = (cs: Check[]) => cs.filter(c => c.state === 'bad')
