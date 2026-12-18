/**
 * Експорт таблиці запусків у оформлені файли: Excel (.xlsx) і PDF.
 * Бібліотеки важкі, тому вантажаться лише в момент експорту (динамічний import).
 * Стиль — мінімалістичний, у фірмових кольорах Карабаса: білий, графітовий, коралово-червоний акцент.
 */
import type { Launch } from '../types'
import { adsManagerUrl, campaignName, fmtDate, fmtDateTime, fmtNum, fmtMoney, launchNo, todayISO } from './format'
import { xlMoneyFmt } from './money'
import { sourceLabel } from './sheets'
import { metaShort, showEnd } from './metaStatus'
import { budgetOf } from '../components/InfoBar'
import { fmtPay, fmtPayNative, invoicesOf, PAY_LABEL, payAmount, payState, paySums, type PaymentsConfig } from './payments'
import { capacityOf, eventPerTicket, fillOf, showsOf, reservedOf, salesByEvent, soldOf, ticketTotals, type EventSales, type TicketTotals } from './tickets'

export const BRAND = {
  accent: '#E8432E',
  ink: '#16161A',
  text: '#2B2B30',
  muted: '#8C8C94',
  hair: '#E7E5E2',
  paper: '#FAF8F6',
  today: '#FFF6DF',
  good: '#1F8A4C',
}
export const ARGB = (hex: string) => 'FF' + hex.replace('#', '').toUpperCase()

export interface ExportMeta {
  /** Наприклад: «Таблиця 2026» */
  scope: string
  /** Активні фільтри людською мовою */
  filters: string[]
  lastSpend?: string | null
  lastSales?: string | null
  /** Оплата за запуски (якщо увімкнено): додає колонки й підсумки оплат */
  payments?: PaymentsConfig
}

// Квитки: лише фактично продані (без «у реалізації»), кожна подія один раз — див. lib/tickets.ts
interface Totals { count: number; active: number; budget: number; spent: number; tix: TicketTotals }
function totals(rows: Launch[]): Totals {
  const t = rows.reduce<Omit<Totals, 'tix'>>((t, r) => {
    t.count++
    if (r.status === 'в показе') t.active++
    t.budget += budgetOf(r)?.amount ?? 0
    t.spent += r.spent_usd ?? 0
    return t
  }, { count: 0, active: 0, budget: 0, spent: 0 })
  return { ...t, tix: ticketTotals(rows) }
}

export const nowLabel = () => fmtDateTime(new Date().toISOString())
const statusLabel = (s: string | null) => (s === 'в показе' ? 'в показі' : s ?? '')
export const saveBlob = (blob: Blob, name: string) => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}

/* ───────────────────────────── Excel ───────────────────────────── */

type Kind = 'text' | 'wrap' | 'date' | 'usd' | 'int' | 'link' | 'bool' | 'pay'
interface XCol { h: string; w: number; kind: Kind; get: (l: Launch, ev?: Map<string, EventSales>) => unknown }

const toDate = (iso: string | null | undefined) => (iso ? new Date(iso.slice(0, 10) + 'T00:00:00Z') : null)

const XCOLS_BASE: XCol[] = [
  { h: '№', w: 7, kind: 'text', get: l => launchNo(l) },
  { h: 'Подія', w: 36, kind: 'wrap', get: l => l.event_name },
  { h: 'Місто', w: 14, kind: 'text', get: l => l.city },
  { h: 'Дата події', w: 11.5, kind: 'date', get: l => toDate(l.event_date) },
  { h: 'Час', w: 8, kind: 'text', get: l => l.event_time },
  { h: 'Старт РК', w: 11.5, kind: 'date', get: l => toDate(l.start_date) },
  { h: 'Тип РК', w: 25, kind: 'text', get: l => l.campaign_type },
  { h: 'Статус', w: 11, kind: 'text', get: l => statusLabel(l.status) },
  { h: 'Статус у Meta', w: 14, kind: 'text', get: l => metaShort(l.meta_status)?.label ?? null },
  { h: 'Перший показ', w: 11.5, kind: 'date', get: l => toDate(l.first_impression_date) },
  { h: 'Кінець показів', w: 11.5, kind: 'date', get: l => toDate(showEnd(l).date) },
  { h: 'Добовий бюджет', w: 12, kind: 'usd', get: l => l.daily_budget },
  { h: 'Загальний бюджет', w: 12, kind: 'usd', get: l => l.total_budget },
  { h: 'Витрати META', w: 14, kind: 'usd', get: l => l.spent_usd },
  { h: 'Квитків продано', w: 11, kind: 'int', get: l => soldOf(l) },
  { h: 'У реалізації', w: 10, kind: 'int', get: l => (l.tickets_sold != null ? reservedOf(l) : null) },
  { h: 'Разом у звіті', w: 10, kind: 'int', get: l => l.tickets_sold },
  { h: 'Ємність залу', w: 10, kind: 'int', get: l => l.hall_capacity ?? null },
  { h: 'Показів', w: 8, kind: 'int', get: l => (l.hall_capacity ? showsOf(l) : null) },
  { h: 'Місць на всі покази', w: 11, kind: 'int', get: l => capacityOf(l) },
  { h: '% продано від ємності', w: 11, kind: 'int', get: l => { const f = fillOf(l); return f == null ? null : Math.round(f * 100) } },
  { h: 'Реклама на проданий квиток', w: 12, kind: 'usd', get: (l, ev) => (ev ? eventPerTicket(l, ev).perTicket : null) },
  { h: 'Запуск', w: 8, kind: 'bool', get: l => l.is_launched },
  { h: 'Звіт', w: 7, kind: 'bool', get: l => l.is_reported },
  { h: 'Назва в кабінеті', w: 34, kind: 'wrap', get: l => campaignName(l) },
  { h: 'ID групи (ad set)', w: 19, kind: 'text', get: l => l.adset_id },
  { h: 'Ads Manager', w: 12, kind: 'link', get: l => adsManagerUrl(l) },
  { h: 'Сторінка події', w: 12, kind: 'link', get: l => l.event_url },
  { h: 'Таблиця', w: 10, kind: 'text', get: l => sourceLabel(l.source) },
  { h: 'Примітка', w: 30, kind: 'wrap', get: l => l.note },
]

/** Колонки оплати — перед «Запуск»; суми у валюті оплат. */
function payCols(cfg: PaymentsConfig): XCol[] {
  return [
    { h: 'Оплата', w: 16, kind: 'text', get: l => (payState(l) === 'none' ? null : PAY_LABEL[payState(l)]) },
    { h: 'Сума оплати', w: 11, kind: 'pay', get: l => (payState(l) === 'none' || payState(l) === 'free' ? null : payAmount(l, cfg)) },
    { h: 'Рахунок', w: 18, kind: 'wrap', get: l => l.pay_invoice },
    { h: 'Рахунок виставлено', w: 11.5, kind: 'date', get: l => toDate(l.pay_invoiced_at) },
    { h: 'Оплачено', w: 11.5, kind: 'date', get: l => toDate(l.pay_paid_at) },
  ]
}

/** Аркуш «Оплати»: підсумки за статусами і список рахунків. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function addPaymentsSheet(wb: any, rows: Launch[], meta: ExportMeta, pay: PaymentsConfig, font: (o?: Partial<{ size: number; bold: boolean; color: string; italic: boolean }>) => unknown) {
  const ps = wb.addWorksheet('Оплати', { views: [{ showGridLines: false }] })
  ps.columns = [{ width: 34 }, { width: 14 }, { width: 14 }, { width: 12 }, { width: 14 }]
  const money = xlMoneyFmt('#,##0.00')
  ps.getCell(1, 1).value = 'Оплата за запуски'
  ps.getCell(1, 1).font = font({ size: 14, bold: true, color: BRAND.ink })
  ps.getCell(2, 1).value = [meta.scope, meta.filters.length ? meta.filters.join(' · ') : 'усі запуски'].join('  ·  ') +
    (pay.rate != null ? `  ·  ставка за замовчуванням ${fmtPayNative(pay.rate, pay)}` : '')
  ps.getCell(2, 1).font = font({ size: 9, color: BRAND.muted })
  const s = paySums(rows, pay)
  const head = (r: number, cells: string[]) => cells.forEach((h, i) => {
    const c = ps.getCell(r, i + 1)
    c.value = h
    c.font = font({ size: 9, bold: true, color: '#FFFFFF' })
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(BRAND.ink) } }
    c.alignment = { horizontal: i ? 'right' : 'left' }
  })
  head(4, ['Статус', 'Запусків', 'Сума'])
  const lines: [string, number, number][] = [
    ['Не оплачено (без рахунку)', s.unpaid.n, s.unpaid.sum],
    ['Рахунок виставлено, чекає оплати', s.invoiced.n, s.invoiced.sum],
    ['Разом до оплати', s.unpaid.n + s.invoiced.n, s.unpaid.sum + s.invoiced.sum],
    ['Оплачено', s.paid.n, s.paid.sum],
  ]
  lines.forEach(([l, n, v], i) => {
    const r = 5 + i
    ps.getCell(r, 1).value = l
    ps.getCell(r, 2).value = n
    ps.getCell(r, 3).value = v
    ps.getCell(r, 3).numFmt = money
    for (let c = 1; c <= 3; c++) ps.getCell(r, c).font = font({ bold: i === 2, color: BRAND.text })
  })
  let r = 11
  if (s.noRate) {
    ps.getCell(10, 1).value = `Без ставки (рахуються як 0): ${s.noRate}`
    ps.getCell(10, 1).font = font({ size: 9, italic: true, color: BRAND.accent })
  }
  const inv = invoicesOf(rows, pay)
  if (inv.length) {
    head(r, ['Рахунок', 'Виставлено', 'Оплачено', 'Запусків', 'Сума'])
    for (const x of inv) {
      r++
      ps.getCell(r, 1).value = x.label
      ps.getCell(r, 2).value = toDate(x.date)
      ps.getCell(r, 2).numFmt = 'dd.mm.yyyy'
      ps.getCell(r, 3).value = x.paid ? (toDate(x.paidAt) ?? 'так') : 'не оплачено'
      if (x.paid && x.paidAt) ps.getCell(r, 3).numFmt = 'dd.mm.yyyy'
      ps.getCell(r, 4).value = x.launches.length
      ps.getCell(r, 5).value = x.sum
      ps.getCell(r, 5).numFmt = money
      for (let c = 1; c <= 5; c++) {
        ps.getCell(r, c).font = font({ color: x.paid ? BRAND.muted : BRAND.text })
        ps.getCell(r, c).alignment = { horizontal: c === 1 ? 'left' : 'right' }
      }
    }
  }
}

export async function exportXlsx(rows: Launch[], meta: ExportMeta, file: string) {
  const pay = meta.payments
  const XCOLS = pay ? (() => {
    const i = XCOLS_BASE.findIndex(c => c.h === 'Запуск')
    return [...XCOLS_BASE.slice(0, i), ...payCols(pay), ...XCOLS_BASE.slice(i)]
  })() : XCOLS_BASE
  const RIGHT: Kind[] = ['usd', 'int', 'pay']
  const mod = await import('exceljs')
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Карабас · Запуски РК'
  wb.created = new Date()
  const t = totals(rows)
  const ev = salesByEvent(rows)
  const today = todayISO()
  const font = (o: Partial<{ size: number; bold: boolean; color: string; italic: boolean }> = {}) =>
    ({ name: 'Calibri', size: o.size ?? 10, bold: o.bold, italic: o.italic, color: { argb: ARGB(o.color ?? BRAND.text) } })
  const hair = { style: 'thin' as const, color: { argb: ARGB(BRAND.hair) } }

  const ws = wb.addWorksheet('Запуски', {
    views: [{ state: 'frozen', ySplit: 8, xSplit: 2, showGridLines: false }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: '&L&8Карабас · Запуски РК&R&8стор. &P з &N' },
  })
  ws.columns = XCOLS.map(c => ({ width: c.w }))
  const last = XCOLS.length

  // Шапка: бренд, назва звіту, службовий рядок
  ws.getRow(1).height = 30
  ws.getCell(1, 1).value = 'Карабас'
  ws.getCell(1, 1).font = font({ size: 22, bold: true, color: BRAND.accent })
  ws.getCell(1, 3).value = 'Звіт по запусках реклами'
  ws.getCell(1, 3).font = font({ size: 14, bold: true, color: BRAND.ink })
  ws.getCell(1, 3).alignment = { vertical: 'bottom' }
  ws.getCell(1, 1).alignment = { vertical: 'bottom' }
  ws.getCell(2, 1).value = [meta.scope, meta.filters.length ? meta.filters.join(' · ') : 'усі запуски'].join('  ·  ')
  ws.getCell(2, 1).font = font({ size: 10, color: BRAND.text })
  ws.getCell(3, 1).value = [
    `Сформовано ${nowLabel()}`,
    meta.lastSpend ? `витрати Meta на ${fmtDateTime(meta.lastSpend)}` : null,
    meta.lastSales ? `продажі Karabas на ${fmtDateTime(meta.lastSales)}` : null,
  ].filter(Boolean).join('  ·  ')
  ws.getCell(3, 1).font = font({ size: 9, color: BRAND.muted })
  // Тонка акцентна лінія під шапкою
  for (let c = 1; c <= last; c++) ws.getCell(3, c).border = { bottom: { style: 'medium', color: { argb: ARGB(BRAND.accent) } } }

  // Плитки-підсумки: підпис дрібно, значення великим
  const kpis: [string, string | number, string?][] = [
    ['Запусків', t.count, '#,##0'],
    ['У показі', t.active, '#,##0'],
    ['Бюджет', Math.round(t.budget), xlMoneyFmt('#,##0')],
    ['Витрати META', Math.round(t.spent), xlMoneyFmt('#,##0')],
    ['Використано бюджету', t.budget ? t.spent / t.budget : '—', '0%'],
    ['Квитків продано', t.tix.sold, '#,##0'],
    ['Реклама на квиток', t.tix.perTicket ?? '—', xlMoneyFmt('#,##0.00')],
  ]
  const kpiCols = [1, 3, 5, 8, 11, 14, 17]
  kpis.forEach(([label, value, fmt], i) => {
    const col = kpiCols[i]
    const l = ws.getCell(5, col)
    l.value = label.toUpperCase()
    l.font = font({ size: 8, bold: true, color: BRAND.muted })
    const v = ws.getCell(6, col)
    v.value = value
    v.font = font({ size: 16, bold: true, color: BRAND.ink })
    v.alignment = { horizontal: 'left' }
    if (fmt && typeof value === 'number') v.numFmt = fmt
  })
  ws.getRow(6).height = 24

  // Заголовки таблиці
  const HEAD = 8
  const head = ws.getRow(HEAD)
  head.height = 30
  XCOLS.forEach((c, i) => {
    const cell = head.getCell(i + 1)
    cell.value = c.h
    cell.font = font({ size: 9, bold: true, color: '#FFFFFF' })
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(BRAND.ink) } }
    cell.alignment = { vertical: 'middle', horizontal: RIGHT.includes(c.kind) ? 'right' : ['bool', 'date'].includes(c.kind) ? 'center' : 'left', wrapText: true }
    cell.border = { bottom: { style: 'medium', color: { argb: ARGB(BRAND.accent) } } }
  })

  // Рядки
  rows.forEach((r, i) => {
    const row = ws.getRow(HEAD + 1 + i)
    const past = !!r.event_date && r.event_date < today
    const isToday = r.event_date === today
    XCOLS.forEach((c, j) => {
      const cell = row.getCell(j + 1)
      const v = c.get(r, ev)
      if (c.kind === 'link') {
        cell.value = v ? { text: 'відкрити ↗', hyperlink: String(v) } : null
        cell.font = { ...font({ color: v ? BRAND.accent : BRAND.muted }), underline: !!v }
      } else if (c.kind === 'bool') {
        cell.value = v ? '✓' : ''
        cell.font = font({ bold: true, color: BRAND.good })
      } else {
        cell.value = v === undefined || v === '' ? null : (v as string | number | Date | null)
        cell.font = font({ color: past ? BRAND.muted : BRAND.text, bold: j === 1 && !past })
      }
      if (c.kind === 'usd') cell.numFmt = xlMoneyFmt('#,##0.00')
      if (c.kind === 'pay' && pay) cell.numFmt = xlMoneyFmt('#,##0.00')
      if (c.kind === 'int') cell.numFmt = '#,##0'
      if (c.kind === 'date') cell.numFmt = 'dd.mm.yyyy'
      cell.alignment = {
        vertical: 'top',
        wrapText: c.kind === 'wrap',
        horizontal: RIGHT.includes(c.kind) ? 'right' : ['bool', 'date'].includes(c.kind) ? 'center' : 'left',
      }
      cell.border = { bottom: hair }
      if (isToday) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(BRAND.today) } }
    })
  })

  // Підсумковий рядок
  const tr = ws.getRow(HEAD + rows.length + 1)
  tr.height = 22
  const idx = (h: string) => XCOLS.findIndex(c => c.h === h) + 1
  tr.getCell(1).value = 'Разом'
  tr.getCell(2).value = `${fmtNum(t.count)} запусків`
  // SUBTOTAL рахує лише видимі рядки — підсумок змінюється разом з автофільтром Excel
  const sum = (h: string) => {
    const c = XCOLS[idx(h) - 1]
    const col = ws.getColumn(idx(h)).letter
    const result = rows.reduce((a, r) => a + (Number(c.get(r)) || 0), 0)
    return { formula: `SUBTOTAL(9,${col}${HEAD + 1}:${col}${HEAD + rows.length})`, result: Math.round(result * 100) / 100 }
  }
  tr.getCell(idx('Загальний бюджет')).value = sum('Загальний бюджет')
  tr.getCell(idx('Витрати META')).value = sum('Витрати META')
  // Квитки — не SUBTOTAL: подія з кількома запусками має рахуватися один раз (тільки продані)
  tr.getCell(idx('Квитків продано')).value = t.tix.sold
  tr.getCell(idx('У реалізації')).value = t.tix.reserved
  tr.getCell(idx('Разом у звіті')).value = t.tix.total
  tr.getCell(idx('Реклама на проданий квиток')).value = t.tix.perTicket
  tr.getCell(idx('Реклама на проданий квиток')).numFmt = xlMoneyFmt('#,##0.00')
  for (const h of ['Квитків продано', 'У реалізації', 'Разом у звіті']) tr.getCell(idx(h)).numFmt = '#,##0'
  tr.getCell(idx('Квитків продано')).note = 'Фактично продані квитки (без «у реалізації»). Кожна подія рахується один раз, навіть якщо на неї кілька запусків. Підсумок не змінюється від автофільтра Excel.'
  tr.getCell(idx('Реклама на проданий квиток')).note = 'Витрати всіх запусків подій з продажами / продані квитки (кожна подія один раз).'
  for (let c = 1; c <= last; c++) {
    const cell = tr.getCell(c)
    cell.font = font({ bold: true, color: BRAND.ink })
    cell.border = { top: { style: 'medium', color: { argb: ARGB(BRAND.ink) } } }
    cell.alignment = { vertical: 'middle', horizontal: c >= idx('Добовий бюджет') && c <= idx('Реклама на проданий квиток') ? 'right' : 'left' }
  }
  tr.getCell(idx('Загальний бюджет')).numFmt = xlMoneyFmt('#,##0.00')
  tr.getCell(idx('Витрати META')).numFmt = xlMoneyFmt('#,##0.00')
  tr.getCell(idx('Квитків продано')).numFmt = '#,##0'
  if (pay) {
    const c = tr.getCell(idx('Сума оплати'))
    c.value = sum('Сума оплати')
    c.numFmt = xlMoneyFmt('#,##0.00')
    c.alignment = { vertical: 'middle', horizontal: 'right' }
  }

  ws.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD + Math.max(rows.length, 1), column: last } }
  ws.pageSetup.printTitlesRow = `${HEAD}:${HEAD}`

  if (pay) addPaymentsSheet(wb, rows, meta, pay, font)

  // Другий аркуш — по містах
  const cityRows = new Map<string, Launch[]>()
  for (const r of rows) {
    const k = r.city || '—'
    cityRows.set(k, [...(cityRows.get(k) ?? []), r])
  }
  const byCity = new Map([...cityRows].map(([k, rs]) => [k, totals(rs)] as const))
  const cs = wb.addWorksheet('По містах', { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] })
  cs.columns = [{ width: 24 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }]
  cs.getCell(1, 1).value = 'Карабас'
  cs.getCell(1, 1).font = font({ size: 22, bold: true, color: BRAND.accent })
  cs.getCell(2, 1).value = 'Підсумки по містах · ' + (meta.filters.length ? meta.filters.join(' · ') : 'усі запуски')
  cs.getCell(2, 1).font = font({ size: 10, color: BRAND.muted })
  for (let c = 1; c <= 7; c++) cs.getCell(2, c).border = { bottom: { style: 'medium', color: { argb: ARGB(BRAND.accent) } } }
  const ch = ['Місто', 'Запусків', 'У показі', 'Бюджет', 'Витрати META', 'Квитків продано', 'Реклама на проданий квиток']
  ch.forEach((h, i) => {
    const cell = cs.getCell(4, i + 1)
    cell.value = h
    cell.font = font({ size: 9, bold: true, color: '#FFFFFF' })
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(BRAND.ink) } }
    cell.alignment = { horizontal: i ? 'right' : 'left', vertical: 'middle' }
  })
  cs.getRow(4).height = 24
  ;[...byCity.entries()].sort((a, b) => b[1].spent - a[1].spent).forEach(([city, v], i) => {
    const row = cs.getRow(5 + i)
    const vals = [city, v.count, v.active, v.budget, v.spent, v.tix.sold || null, v.tix.perTicket]
    vals.forEach((x, j) => {
      const cell = row.getCell(j + 1)
      cell.value = x as string | number | null
      cell.font = font({ bold: j === 0 })
      cell.border = { bottom: hair }
      cell.alignment = { horizontal: j ? 'right' : 'left' }
      if (j === 3 || j === 4) cell.numFmt = xlMoneyFmt('#,##0')
      if (j === 1 || j === 2 || j === 5) cell.numFmt = '#,##0'
      if (j === 6) cell.numFmt = xlMoneyFmt('#,##0.00')
    })
  })

  const buf = await wb.xlsx.writeBuffer()
  saveBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), file)
}

/* ───────────────────────────── PDF ───────────────────────────── */

type PM = typeof import('pdfmake/build/pdfmake')
/** pdfmake зі шрифтами Roboto (кирилиця) — вантажиться лише під час експорту. */
export async function loadPdfMake(): Promise<PM> {
  const [pmMod, vfsMod] = await Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')])
  const pdfMake = ((pmMod as unknown as { default?: PM }).default ?? pmMod) as PM
  const vfs = (vfsMod as unknown as { default?: Record<string, string> }).default ?? (vfsMod as unknown as Record<string, string>)
  pdfMake.addVirtualFileSystem(vfs)
  return pdfMake
}
/** Завантажує готовий опис документа pdfmake у файл. */
/** У шрифті Roboto немає знака гривні ₴ — у PDF пишемо «грн». */
function noHryvniaSign<T>(v: T): T {
  if (typeof v === 'string') return v.replace(/\s?₴/g, ' грн') as T
  if (Array.isArray(v)) return v.map(noHryvniaSign) as T
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = noHryvniaSign(x)
    return out as T
  }
  return v
}

export async function downloadPdf(doc: unknown, file: string) {
  const pdfMake = await loadPdfMake()
  await pdfMake.createPdf(noHryvniaSign(doc) as Parameters<PM['createPdf']>[0]).download(file)
}

export async function exportPdf(rows: Launch[], meta: ExportMeta, file: string) {
  const pdfMake = await loadPdfMake()

  const t = totals(rows)
  const today = todayISO()
  const W = 841.89 - 2 * 34 // A4 альбомна мінус поля

  const kpi = (label: string, value: string, sub?: string) => ({
    stack: [
      { text: label.toUpperCase(), fontSize: 6.5, bold: true, color: BRAND.muted, characterSpacing: 0.9 },
      { text: value, fontSize: 17, bold: true, color: BRAND.ink, margin: [0, 3, 0, 0] },
      sub ? { text: sub, fontSize: 7.5, color: BRAND.muted, margin: [0, 1, 0, 0] } : { text: ' ', fontSize: 7.5 },
    ],
  })
  const usedPct = t.budget ? Math.round((t.spent / t.budget) * 100) : null

  const th = (text: string, alignment: 'left' | 'right' | 'center' = 'left') =>
    ({ text: text.toUpperCase(), fontSize: 6.5, bold: true, color: BRAND.muted, characterSpacing: 0.6, alignment, margin: [0, 2, 0, 4] })

  const pay = meta.payments
  const body: unknown[][] = [[
    th('№'), th('Подія'), th('Дата події'), th('Старт РК'), th('Тип РК'), th('Статус'),
    th('Бюджет', 'right'), th('Витрати META', 'right'), th('Квитків продано', 'right'),
    ...(pay ? [th('Оплата', 'right')] : []),
  ]]
  for (const r of rows) {
    const past = !!r.event_date && r.event_date < today
    const isToday = r.event_date === today
    const color = past ? BRAND.muted : BRAND.text
    const b = budgetOf(r)
    const pct = b && r.spent_usd != null ? Math.round((r.spent_usd / b.amount) * 100) : null
    const fill = isToday ? BRAND.today : undefined
    const cell = (o: Record<string, unknown>) => ({ color, fillColor: fill, ...o })
    const active = r.status === 'в показе'
    body.push([
      cell({ text: launchNo(r), fontSize: 7.5, color: BRAND.muted }),
      cell({ stack: [
        { text: r.event_name ?? '—', bold: !past, fontSize: 8.5 },
        { text: [r.city, isToday ? 'сьогодні' : null].filter(Boolean).join(' · '), fontSize: 7, color: isToday ? BRAND.accent : BRAND.muted, margin: [0, 1, 0, 0] },
      ] }),
      cell({ stack: [
        { text: fmtDate(r.event_date), fontSize: 8 },
        r.event_time ? { text: r.event_time, fontSize: 7, color: BRAND.muted, margin: [0, 1, 0, 0] } : null,
      ].filter(Boolean) }),
      cell({ text: fmtDate(r.start_date), fontSize: 8 }),
      cell({ text: r.campaign_type ?? '—', fontSize: 7.5 }),
      cell({ text: [{ text: '● ', color: active ? BRAND.good : BRAND.hair }, statusLabel(r.status) || '—'], fontSize: 7.5 }),
      cell({ stack: [
        { text: r.total_budget ? fmtMoney(r.total_budget) : r.daily_budget ? `${fmtMoney(r.daily_budget)}/д` : '—', fontSize: 8 },
        b?.derived ? { text: `≈ ${fmtMoney(Math.round(b.amount))}`, fontSize: 6.5, color: BRAND.muted } : null,
      ].filter(Boolean), alignment: 'right' }),
      cell({ stack: [
        { text: r.spent_usd != null ? fmtMoney(r.spent_usd) : '—', fontSize: 8 },
        pct != null ? { text: `${pct}% бюджету`, fontSize: 6.5, color: pct > 102 ? BRAND.accent : BRAND.muted } : null,
      ].filter(Boolean), alignment: 'right' }),
      cell({ stack: [
        { text: r.tickets_sold != null ? fmtNum(soldOf(r)) : '—', fontSize: 8, bold: r.tickets_sold != null && !past },
        reservedOf(r) ? { text: `+${fmtNum(reservedOf(r))} у реаліз.`, fontSize: 6.5, color: BRAND.muted } : null,
      ].filter(Boolean), alignment: 'right' }),
      ...(pay ? [(() => {
        const st = payState(r)
        if (st === 'none') return cell({ text: '—', fontSize: 8, alignment: 'right' })
        const d = st === 'paid' ? r.pay_paid_at : st === 'invoiced' ? r.pay_invoiced_at : null
        return cell({ stack: [
          { text: st === 'free' ? '—' : fmtPay(payAmount(r, pay), pay), fontSize: 8 },
          { text: PAY_LABEL[st] + (d ? ` ${fmtDate(d, true)}` : ''), fontSize: 6.5, color: st === 'paid' ? BRAND.good : st === 'unpaid' ? BRAND.accent : BRAND.muted },
        ], alignment: 'right' })
      })()] : []),
    ])
  }
  const ps = pay ? paySums(rows, pay) : null
  body.push([
    { text: '' },
    { text: `Разом · ${fmtNum(t.count)} запусків`, bold: true, fontSize: 8.5, color: BRAND.ink, colSpan: 5 }, {}, {}, {}, {},
    { text: fmtMoney(Math.round(t.budget)), bold: true, fontSize: 8.5, alignment: 'right', color: BRAND.ink },
    { text: fmtMoney(Math.round(t.spent)), bold: true, fontSize: 8.5, alignment: 'right', color: BRAND.ink },
    { text: fmtNum(t.tix.sold), bold: true, fontSize: 8.5, alignment: 'right', color: BRAND.ink },
    ...(pay && ps ? [{ text: fmtPay(ps.unpaid.sum + ps.invoiced.sum + ps.paid.sum, pay), bold: true, fontSize: 8.5, alignment: 'right', color: BRAND.ink }] : []),
  ])

  const logo = {
    width: 26,
    stack: [
      { canvas: [{ type: 'rect', x: 0, y: 0, w: 26, h: 26, r: 7, color: BRAND.accent }] },
      { text: 'K', color: '#FFFFFF', bold: true, fontSize: 15, alignment: 'center', relativePosition: { x: 0, y: -21.5 }, width: 26 },
    ],
  }

  const doc = {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [34, 34, 34, 40],
    info: { title: 'Карабас · Звіт по запусках РК', author: 'Карабас · Запуски РК', creator: 'Карабас · Запуски РК' },
    defaultStyle: { font: 'Roboto', fontSize: 8.5, color: BRAND.text, lineHeight: 1.15 },
    footer: (page: number, pages: number) => ({
      margin: [34, 10, 34, 0],
      columns: [
        { text: [{ text: 'Карабас', bold: true, color: BRAND.accent }, { text: '  ·  Запуски РК  ·  karabas.com', color: BRAND.muted }], fontSize: 7 },
        { text: `${page} / ${pages}`, alignment: 'right', fontSize: 7, color: BRAND.muted },
      ],
    }),
    content: [
      {
        columns: [
          logo,
          { width: 'auto', margin: [9, 1, 0, 0], stack: [
            { text: 'Карабас', fontSize: 15, bold: true, color: BRAND.ink, lineHeight: 1 },
            { text: 'ЗАПУСКИ РК', fontSize: 6.5, bold: true, color: BRAND.muted, characterSpacing: 1.4, margin: [0, 2, 0, 0] },
          ] },
          { width: '*', alignment: 'right', stack: [
            { text: 'Звіт по запусках реклами', fontSize: 13, bold: true, color: BRAND.ink },
            { text: `Сформовано ${nowLabel()}`, fontSize: 7.5, color: BRAND.muted, margin: [0, 2, 0, 0] },
          ] },
        ],
      },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 1.2, lineColor: BRAND.accent }], margin: [0, 12, 0, 8] },
      {
        text: [
          { text: meta.scope, bold: true, color: BRAND.ink },
          { text: '   ' + (meta.filters.length ? meta.filters.join('  ·  ') : 'усі запуски'), color: BRAND.text },
        ],
        fontSize: 8.5,
      },
      {
        text: [
          meta.lastSpend ? `Витрати Meta на ${fmtDateTime(meta.lastSpend)}` : null,
          meta.lastSales ? `продажі Karabas на ${fmtDateTime(meta.lastSales)}` : null,
        ].filter(Boolean).join('   ·   ') || ' ',
        fontSize: 7, color: BRAND.muted, margin: [0, 2, 0, 0],
      },
      {
        margin: [0, 14, 0, 16],
        table: {
          widths: pay ? ['*', '*', '*', '*', '*', '*'] : ['*', '*', '*', '*', '*'],
          body: [[
            kpi('Запусків', fmtNum(t.count)),
            kpi('У показі', fmtNum(t.active)),
            kpi('Витрати META', fmtMoney(Math.round(t.spent)), usedPct != null ? `${usedPct}% з ${fmtMoney(Math.round(t.budget))} бюджету` : undefined),
            kpi('Квитків продано', fmtNum(t.tix.sold), t.tix.events ? `по ${fmtNum(t.tix.events)} подіях${t.tix.reserved ? ` · ще ${fmtNum(t.tix.reserved)} у реалізації` : ''}` : undefined),
            kpi('Реклама на квиток', t.tix.perTicket ? fmtMoney(Math.round(t.tix.perTicket * 100) / 100) : '—', 'на проданий квиток, кожна подія один раз'),
            ...(pay && ps ? [kpi('До оплати', fmtPay(ps.unpaid.sum + ps.invoiced.sum, pay), `${fmtNum(ps.unpaid.n)} без рахунку · ${fmtNum(ps.invoiced.n)} у рахунках · оплачено ${fmtPay(ps.paid.sum, pay)}`)] : []),
          ]],
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: (i: number, node: { table: { widths: unknown[] } }) => (i === 0 || i === node.table.widths.length ? 0 : 0.6),
          vLineColor: () => BRAND.hair,
          paddingLeft: (i: number) => (i === 0 ? 0 : 14),
          paddingRight: () => 8,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
      },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: pay ? [26, '*', 52, 46, 84, 52, 60, 64, 46, 66] : [26, '*', 52, 46, 92, 58, 62, 66, 46],
          body,
        },
        layout: {
          hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 1 ? 0.9 : i === node.table.body.length - 1 ? 0.9 : i === 0 || i === node.table.body.length ? 0 : 0.4),
          hLineColor: (i: number, node: { table: { body: unknown[] } }) => (i === 1 || i === node.table.body.length - 1 ? BRAND.ink : BRAND.hair),
          vLineWidth: () => 0,
          paddingLeft: (i: number) => (i === 0 ? 0 : 6),
          paddingRight: (i: number, node: { table: { widths: unknown[] } }) => (i === node.table.widths.length - 1 ? 0 : 6),
          paddingTop: () => 5,
          paddingBottom: () => 5,
        },
      },
      rows.length === 0 ? { text: 'За обраними фільтрами запусків немає.', color: BRAND.muted, margin: [0, 12, 0, 0] } : null,
    ].filter(Boolean),
  }

  await pdfMake.createPdf(noHryvniaSign(doc) as unknown as Parameters<PM['createPdf']>[0]).download(file)
}
