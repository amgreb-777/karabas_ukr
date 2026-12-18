import type { Launch } from '../types'
import { kyivDate } from './metaStatus'
import { capacityOf, fillOf, reservedOf, showsOf, soldOf } from './tickets'
import { accountFor } from './accounts'
import { PAY_LABEL, payAmount, payState, type PaymentsConfig } from './payments'
import { sourceLabel } from './sheets'

export const MONTHS_SHORT = ['січ', 'лют', 'бер', 'квіт', 'трав', 'черв', 'лип', 'серп', 'вер', 'жовт', 'лист', 'груд']
export const MONTHS_FULL = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень']

export function todayISO(): string {
  const d = new Date()
  const off = d.getTimezoneOffset()
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10)
}

export function fmtDate(iso: string | null | undefined, short = false): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return short ? `${d}.${m}` : `${d}.${m}.${y}`
}

/** Додаткова таблиця teatr.org веде власну нумерацію — показуємо її з префіксом «Т». */
export const TEATR_SOURCE = 'sheet_teatr'
export function launchNo(l: Pick<Launch, 'row_no' | 'source'>): string {
  return l.source === TEATR_SOURCE ? `Т${l.row_no}` : String(l.row_no)
}

/** Для запусків з таблиці teatr.org звіт не потрібен — вони не входять у метрики звітів. */
export function needsReport(l: Pick<Launch, 'source'>): boolean {
  return l.source !== TEATR_SOURCE
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function daysUntil(iso: string | null): number | null {
  if (!iso) return null
  const a = new Date(todayISO() + 'T00:00:00Z').getTime()
  const b = new Date(iso + 'T00:00:00Z').getTime()
  return Math.round((b - a) / 86400000)
}

export function monthKey(iso: string | null): string | null {
  return iso ? iso.slice(0, 7) : null
}

export function monthLabel(key: string, full = false): string {
  const [y, m] = key.split('-')
  const name = (full ? MONTHS_FULL : MONTHS_SHORT)[Number(m) - 1]
  if (full) return `${name} ${y}`
  return m === '01' ? `${name}'${y.slice(2)}` : name
}

const nf0 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 })
const nf2 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 })

export function fmtNum(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return digits ? nf2.format(n) : nf0.format(n)
}

/** Суми — у валюті показу (див. lib/money). */
export { fmtMoney, fmtMoneyCents } from './money'
import { curLabel } from './money'

export function campaignName(l: Partial<Launch>): string {
  return [l.campaign_type ?? '', l.city ?? '', fmtDate(l.event_date ?? null).replace('—', ''), l.event_name ?? ''].join(' / ')
}

/** Посилання на групу оголошень в Ads Manager; збережене — пріоритетніше, якщо воно на той самий ad set. */
export function adsManagerUrl(l: Pick<Launch, 'adset_id' | 'ads_manager_url' | 'ad_account_id'> | Partial<Launch>): string | null {
  const id = (l.adset_id ?? '').trim()
  const saved = (l.ads_manager_url ?? '').trim() || null
  if (saved && (!id || saved.includes(id))) return saved
  const acc = id ? accountFor(id, l.ad_account_id) : null
  if (!acc) return saved
  return (
    `https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${acc.id}${acc.business_id ? `&business_id=${acc.business_id}` : ''}` +
    `&date=2023-10-30_${todayISO()}%2Cmaximum&filter_set=SEARCH_BY_CAMPAIGN_IDS-STRING_SET%1EANY%1E%5B%22${id}%22%5D&selected_adset_ids=${id}`
  )
}

export function toCsv(rows: Launch[], pay?: PaymentsConfig): string {
  const cols: [string, (l: Launch) => unknown][] = [
    ['Рік', l => l.year],
    ['№', l => launchNo(l)],
    ['Таблиця', l => sourceLabel(l.source)],
    ['Тип РК', l => l.campaign_type],
    ['Задача на запуск', l => fmtDate(l.task_date)],
    ['Старт РК', l => fmtDate(l.start_date)],
    ['Дата події', l => fmtDate(l.event_date)],
    ['Час події', l => l.event_time ?? ''],
    ['Назва події', l => l.event_name],
    ['Місто', l => l.city],
    ['URL', l => l.event_url],
    ['Назва в рекламному кабінеті', l => campaignName(l)],
    ['ID групи (ad set)', l => l.adset_id],
    ['Ads Manager', l => adsManagerUrl(l)],
    ['Статус', l => l.status],
    ['Добовий бюджет', l => l.daily_budget],
    ['Загальний бюджет', l => l.total_budget],
    ['Бюджет (примітка)', l => l.budget_note],
    ['Примітка', l => l.note],
    ['Посилання на крео', l => l.creative_link],
    ['Запуск', l => (l.is_launched ? 'TRUE' : 'FALSE')],
    ['Звіт', l => (l.is_reported ? 'TRUE' : 'FALSE')],
    ['Завдання на запуск', l => l.brief],
    ['Текст', l => l.ad_text],
    ['Заголовок', l => l.headline],
    ['Статус групи у кабінеті META', l => l.meta_status],
    ['Посилання в оголошенні (Meta)', l => l.meta_ad_link],
    ['Перший день з показами', l => fmtDate(l.first_impression_date)],
    ['Останній день з показами', l => fmtDate(l.last_impression_date)],
    ['Планове завершення (Meta)', l => (l.adset_end ? fmtDate(kyivDate(l.adset_end)) : null)],
    [`Витрати META, ${curLabel()}`, l => l.spent_usd],
    ['Квитків продано, шт', l => soldOf(l)],
    ['У реалізації, шт', l => (l.tickets_sold != null ? reservedOf(l) : null)],
    ['Разом у звіті, шт', l => l.tickets_sold],
    ['Ємність залу, місць', l => l.hall_capacity ?? null],
    ['Показів', l => (l.hall_capacity ? showsOf(l) : null)],
    ['Місць на всі покази', l => capacityOf(l)],
    ['% продано від ємності', l => { const f = fillOf(l); return f == null ? null : Math.round(f * 100) }],
    ['Примітка Meta', l => l.meta_comment],
    ...(pay ? [
      ['Оплата', l => (payState(l) === 'none' ? null : PAY_LABEL[payState(l)])],
      [`Сума оплати, ${curLabel()}`, l => (payState(l) === 'none' || payState(l) === 'free' ? null : payAmount(l, pay))],
      ['Рахунок', l => l.pay_invoice],
      ['Рахунок виставлено', l => fmtDate(l.pay_invoiced_at)],
      ['Оплачено', l => fmtDate(l.pay_paid_at)],
    ] as [string, (l: Launch) => unknown][] : []),
  ]
  const esc = (v: unknown) => {
    if (v === null || v === undefined || v === '—') return ''
    const s = String(v)
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const lines = [cols.map(c => esc(c[0])).join(',')]
  for (const r of rows) lines.push(cols.map(c => esc(c[1](r))).join(','))
  return '﻿' + lines.join('\n')
}

export function download(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

const EVENT_TIME_SRC: Record<string, string> = {
  sheet: 'з таблиці teatr.org',
  site: 'зі сторінки події на karabas.com',
  sales: 'зі звіту продажів',
  manual: 'внесено вручну',
}
/** Підказка, звідки взято час події. */
export const eventTimeSource = (src: string | null | undefined) => (src ? EVENT_TIME_SRC[src] ?? src : '')
