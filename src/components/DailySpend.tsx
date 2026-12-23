import { useEffect, useMemo, useState } from 'react'
import { StackedColumnChart, type StackDatum, type StackSeries } from './Charts'
import { Icon } from './Icon'
import { fmtDateTime, fmtNum, fmtMoney, fmtMoneyCents, monthLabel } from '../lib/format'
import { kyivDay, useDailySpend, type AccountSpend } from '../lib/accountSpend'
import ExportMenu, { type ExportFormat } from './ExportMenu'
import { logActivity } from '../lib/activity'
import type { MonthlyReport, MonthlyRow } from '../lib/dynamicsExport'
import { useActiveAccountIds } from '../lib/accounts'
import { curLabel, isConverted, withSymbol } from '../lib/money'
import { useDataFrom } from '../lib/dataFrom'

/** Колір закріплений за позицією кабінету в «Налаштуваннях». */
const COLORS = ['var(--acc-1)', 'var(--acc-2)', 'var(--acc-3)', 'var(--acc-4)']
const colorAt = (i: number) => COLORS[i] ?? 'var(--cat-other)'
const WD = new Intl.DateTimeFormat('uk-UA', { weekday: 'short', timeZone: 'UTC' })
const DM = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const KEEP_MONTHS = 37 // Meta віддає статистику лише за останні 37 місяців

type Metric = 'spend' | 'impressions' | 'link_clicks'
const METRICS: Metric[] = ['spend', 'impressions', 'link_clicks']

const isYear = (p: string) => p.length === 4
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
}
const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}
function shiftMonth(month: string, by: number) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)
}
const shiftPeriod = (p: string, by: number) => (isYear(p) ? String(Number(p) + by) : shiftMonth(p, by))
const periodName = (p: string) => (isYear(p) ? `${p} рік` : monthLabel(p, true))
const dayHint = (day: string, today: string) => {
  const date = new Date(day + 'T00:00:00Z')
  return `${DM.format(date)} ${day.slice(0, 4)}, ${WD.format(date)}${day === today ? ' · сьогодні, неповний день' : ''}`
}

/** Компактні підписи осі: 500k, 1,5M. */
const compact = (n: number) =>
  n >= 1e6 ? (n / 1e6).toLocaleString('uk-UA', { maximumFractionDigits: 1 }) + 'M' : n >= 1e4 ? fmtNum(n / 1000) + 'k' : fmtNum(n)
const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(2).replace('.', ',') + '%' : '—')
const delta = (a: number, b: number) => (b ? `${a >= b ? '+' : '−'}${Math.abs(Math.round(((a - b) / b) * 100))}%` : '')
const usd0 = (n: number) => withSymbol(fmtNum(n))

/** Сума метрик по кабінетах для кожного «слота» (день місяця або місяць року). */
function bucket(rows: AccountSpend[], slotOf: (day: string) => string | null) {
  const m = new Map<string, Map<string, Record<Metric, number>>>()
  for (const r of rows) {
    const k = slotOf(r.day)
    if (!k) continue
    const byAcc = m.get(k) ?? new Map()
    const v = byAcc.get(r.account_id) ?? { spend: 0, impressions: 0, link_clicks: 0 }
    for (const f of METRICS) v[f] += Number(r[f] ?? 0)
    byAcc.set(r.account_id, v)
    m.set(k, byAcc)
  }
  return m
}
function datum(key: string, label: string, hint: string, cell: Map<string, Record<Metric, number>> | undefined, f: Metric, ids: string[]): StackDatum {
  const values: Record<string, number> = {}
  let total = 0
  for (const id of ids) {
    const v = cell?.get(id)?.[f] ?? 0
    values[id] = f === 'spend' ? Math.round(v) : v
    total += v
  }
  return { key, label, hint, values, total: f === 'spend' ? Math.round(total) : total }
}
/** 9,11 M / 383 604 — у плитках скорочуємо лише від мільйона. */
const big = (n: number) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M` : fmtNum(n))
const sum = (rows: AccountSpend[], f: Metric, id?: string) => rows.filter(r => !id || r.account_id === id).reduce((s, r) => s + Number(r[f] ?? 0), 0)

const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня']
const MONTHS_NOM = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень']
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
const dm = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`
const usdC = (n: number) => fmtMoneyCents(n)
const pct2 = (n: number) => n.toFixed(2).replace('.', ',') + '%'
const usd3 = (n: number) => withSymbol(n.toFixed(3).replace('.', ','))

type Totals = Record<Metric, number>
/** CTR, CPM, CPC за період і їхній розкид по завершених днях (місяцях). */
function rates(total: Totals, slots: Totals[]) {
  const ctr = (t: Totals) => (t.impressions ? (t.link_clicks / t.impressions) * 100 : null)
  const cpm = (t: Totals) => (t.impressions ? (t.spend / t.impressions) * 1000 : null)
  const cpc = (t: Totals) => (t.link_clicks ? t.spend / t.link_clicks : null)
  const range = (f: (t: Totals) => number | null) => {
    const v = slots.map(f).filter((x): x is number => x !== null)
    return v.length > 1 ? [Math.min(...v), Math.max(...v)] as const : null
  }
  return {
    ctr: { value: ctr(total), range: range(ctr) },
    cpm: { value: cpm(total), range: range(cpm) },
    cpc: { value: cpc(total), range: range(cpc) },
  }
}

/** Що показувати: усі кабінети разом (стовпчики з накопиченням), один кабінет або кабінети поруч. */
type AccView = 'all' | 'cmp' | string
function accViews(order: string[]): { id: AccView; label: string; title: string }[] {
  if (order.length < 2) return []
  return [
    { id: 'all', label: 'Разом', title: 'Усі кабінети сукупно' },
    ...order.map((id, i) => ({ id, label: `Кабінет ${i + 1}`, title: `Лише кабінет ${i + 1}` })),
    { id: 'cmp', label: 'Кабінети поруч', title: 'Стовпчик кожного кабінету окремо. Порівняння з іншим періодом у цьому режимі вимкнене' },
  ]
}

/** Доступні періоди: місяці й роки, за які Meta ще віддає статистику і не раніше межі даних простору (від найновіших). */
function usePeriods() {
  const today = kyivDay()
  const curMonth = today.slice(0, 7)
  const curYear = today.slice(0, 4)
  const dataFrom = useDataFrom().slice(0, 7)
  return useMemo(() => {
    const metaFloor = shiftMonth(curMonth, -KEEP_MONTHS)
    const floor = dataFrom > metaFloor && dataFrom <= curMonth ? dataFrom : metaFloor
    const months: string[] = []
    for (let m = curMonth; m >= floor; m = shiftMonth(m, -1)) months.push(m)
    const years: string[] = []
    for (let y = Number(curYear); y >= Number(floor.slice(0, 4)); y--) years.push(String(y))
    return { months, years }
  }, [curMonth, curYear, dataFrom])
}

/** Вибір періоду: стрілки ← → і список «Місяць / Рік цілком». */
export function PeriodPicker({ period, onChange }: { period: string; onChange: (period: string) => void }) {
  const { months, years } = usePeriods()
  const list = isYear(period) ? years : months
  const canPrev = list.includes(shiftPeriod(period, -1))
  const canNext = list.includes(shiftPeriod(period, 1))
  return (
    <div className="ds-month">
      <button type="button" className="btn small icon-only" onClick={() => onChange(shiftPeriod(period, -1))} disabled={!canPrev} aria-label="Попередній період">
        <Icon name="arrowLeft" size={16} />
      </button>
      <select value={period} onChange={e => onChange(e.target.value)} aria-label="Період">
        <optgroup label="Місяць">
          {months.map(m => <option key={m} value={m}>{monthLabel(m, true)}</option>)}
        </optgroup>
        <optgroup label="Рік цілком">
          {years.map(y => <option key={y} value={y}>{y} рік</option>)}
        </optgroup>
      </select>
      <button type="button" className="btn small icon-only" onClick={() => onChange(shiftPeriod(period, 1))} disabled={!canNext} aria-label="Наступний період">
        <Icon name="arrowRight" size={16} />
      </button>
    </div>
  )
}

/** Витрати Meta з кабінетів по днях місяця або по місяцях року, з порівнянням з іншим періодом.
 *  Період керується ззовні (сторінка показує той самий вибір і вгорі). */
export default function DailySpend({ period, onPeriodChange }: { period: string; onPeriodChange: (period: string) => void }) {
  const today = kyivDay()
  const curMonth = today.slice(0, 7)
  const curYear = today.slice(0, 4)
  const [cmpSel, setCmp] = useState<string>('') // період для порівняння ('' — без порівняння)
  const [acc, setAcc] = useState<AccView>('all')
  const activeIds = useActiveAccountIds()
  const main = useDailySpend(period)
  // Поки налаштування не завантажились — кабінети з даних
  const order = useMemo(
    () => activeIds ?? [...new Set((main.rows ?? []).map(r => r.account_id))].sort(),
    [activeIds, main.rows],
  )
  const ACC_VIEWS = accViews(order)
  const single = order.length === 1
  // Кабінет прибрали в налаштуваннях — повертаємось до «Разом»
  useEffect(() => {
    if (acc !== 'all' && acc !== 'cmp' && activeIds && !activeIds.includes(acc)) setAcc('all')
    if (acc === 'cmp' && activeIds && activeIds.length < 2) setAcc('all')
  }, [acc, activeIds])
  // Порівнюємо однакові періоди: місяць з місяцем, рік з роком
  useEffect(() => {
    setCmp(c => (c && (isYear(c) !== isYear(period) || c === period) ? '' : c))
  }, [period])
  // У режимі «кабінети поруч» порівняння періодів вимкнене: інакше 4 стовпчики на день
  const cmp = acc === 'cmp' ? '' : cmpSel
  const ids: string[] = acc === 'all' || acc === 'cmp' ? order : [acc]
  const idsKey = ids.join()
  const orderKey = order.join()
  const other = useDailySpend(cmp || null)
  // Для прогнозу потрібен останній повний тиждень; на початку місяця він захоплює попередній
  const running0 = period === curMonth || period === curYear
  const weekStart = addDays(today, -7)
  const paceMonth = running0 && weekStart < (isYear(period) ? `${period}-01-01` : `${period}-01`) ? weekStart.slice(0, 7) : null
  const pace = useDailySpend(paceMonth)

  const { months, years } = usePeriods()
  const cmpOptions = (isYear(period) ? years : months).filter(p => p !== period)

  const view = useMemo(() => {
    const ids = idsKey.split(',')
    const allRows = [...(main.rows ?? []), ...(other.rows ?? [])]
    const rows = (main.rows ?? []).filter(r => ids.includes(r.account_id))
    const cRows = (other.rows ?? []).filter(r => ids.includes(r.account_id))
    // Колір закріплений за кабінетом, незалежно від того, скільки кабінетів показано
    const series: StackSeries[] = orderKey.split(',').filter(Boolean).map((id, i) => {
      const name = allRows.find(r => r.account_id === id)?.account_name
      return { key: id, label: `Кабінет ${i + 1}${name ? ` · ${name}` : ''}`, color: colorAt(i) }
    }).filter(sr => ids.includes(sr.key))
    const charts: Record<Metric, { data: StackDatum[]; compare: (StackDatum | null)[] | null }> = {
      spend: { data: [], compare: cmp ? [] : null },
      impressions: { data: [], compare: cmp ? [] : null },
      link_clicks: { data: [], compare: cmp ? [] : null },
    }
    if (isYear(period)) {
      const lastMain = period === curYear ? Number(today.slice(5, 7)) : 12
      const mb = bucket(rows, d => d.slice(5, 7))
      const cb = bucket(cRows, d => d.slice(5, 7))
      for (let i = 1; i <= 12; i++) {
        const mm = String(i).padStart(2, '0')
        const k = `${period}-${mm}`
        const hint = monthLabel(k, true) + (k === curMonth ? ' · неповний місяць' : '')
        for (const f of METRICS) {
          charts[f].data.push(datum(k, monthLabel(k), i <= lastMain ? hint : monthLabel(k, true), i <= lastMain ? mb.get(mm) : undefined, f, ids))
          if (cmp) {
            const ck = `${cmp}-${mm}`
            charts[f].compare!.push(datum(ck, ck, monthLabel(ck, true) + (ck === curMonth ? ' · неповний місяць' : ''), cb.get(mm), f, ids))
          }
        }
      }
    } else {
      const lastMain = period === curMonth ? Number(today.slice(8, 10)) : daysIn(period)
      const slots = Math.max(lastMain, cmp ? daysIn(cmp) : 0)
      const mb = bucket(rows, d => d.slice(8, 10))
      const cb = bucket(cRows, d => d.slice(8, 10))
      for (let i = 1; i <= slots; i++) {
        const dd = String(i).padStart(2, '0')
        const day = `${period}-${dd}`
        const inMain = i <= lastMain
        for (const f of METRICS) {
          charts[f].data.push(datum(day, String(i), inMain ? dayHint(day, today) : `${i} число`, inMain ? mb.get(dd) : undefined, f, ids))
          if (cmp) {
            const cday = `${cmp}-${dd}`
            charts[f].compare!.push(i <= daysIn(cmp) ? datum(cday, String(i), dayHint(cday, today), cb.get(dd), f, ids) : null)
          }
        }
      }
    }
    // Підсумки порівняння — за ті самі дні, якщо основний період ще триває (1–5 грудня проти 1–5 листопада)
    const running = period === curMonth || period === curYear
    const cutoff = isYear(period) ? today.slice(5) : today.slice(8)
    const cSame = running ? cRows.filter(r => (isYear(period) ? r.day.slice(5) : r.day.slice(8)) <= cutoff) : cRows
    // Плитки CTR/CPM/CPC: розкид — по завершених слотах (сьогоднішній неповний день не враховуємо)
    const slotKey = (d: string) => (isYear(period) ? d.slice(0, 7) : d)
    const bySlot = new Map<string, Totals>()
    for (const r of rows) {
      if (running && !isYear(period) && r.day >= today) continue
      if (running && isYear(period) && r.day.slice(0, 7) >= curMonth) continue
      const k = slotKey(r.day)
      const v = bySlot.get(k) ?? { spend: 0, impressions: 0, link_clicks: 0 }
      for (const f of METRICS) v[f] += Number(r[f] ?? 0)
      bySlot.set(k, v)
    }
    const totalsAll = Object.fromEntries(METRICS.map(f => [f, sum(rows, f)])) as Totals
    // Плитки «Покази» і «Кліки»: лише завершені дні (сьогоднішній неповний не враховуємо) і середнє за день
    const doneRows = rows.filter(r => r.day < today)
    const doneDaysN = new Set(doneRows.map(r => r.day)).size
    const volume = { impressions: sum(doneRows, 'impressions'), link_clicks: sum(doneRows, 'link_clicks'), days: doneDaysN }

    // Прогноз: витрачено за завершені дні + темп останнього повного тижня × дні, що лишились (разом із сьогоднішнім)
    let forecast: null | { value: number; done: number; doneDays: number; partial: number; left: number; perDay: number; from: string; to: string } = null
    if (running && main.rows && (pace.rows || !paceMonth)) {
      const seen = new Map<string, AccountSpend>()
      for (const r of [...(main.rows ?? []), ...(pace.rows ?? [])]) if (ids.includes(r.account_id)) seen.set(r.account_id + r.day, r)
      const all = [...seen.values()]
      const from = addDays(today, -7)
      const to = addDays(today, -1)
      const perDay = all.filter(r => r.day >= from && r.day <= to).reduce((s2, r) => s2 + Number(r.spend), 0) / 7
      const start = isYear(period) ? `${period}-01-01` : `${period}-01`
      const end = isYear(period) ? `${period}-12-31` : `${period}-${String(daysIn(period)).padStart(2, '0')}`
      const totalDays = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
      const doneDays = Math.round((Date.parse(today) - Date.parse(start)) / 86_400_000)
      const done = rows.filter(r => r.day < today).reduce((s2, r) => s2 + Number(r.spend), 0)
      const partial = rows.filter(r => r.day === today).reduce((s2, r) => s2 + Number(r.spend), 0)
      const left = totalDays - doneDays
      forecast = { value: done + perDay * left, done, doneDays, partial, left, perDay, from, to }
    }

    // Фактичні витрати за період (разом із неповним сьогоднішнім днем) і час останнього оновлення з Meta
    const synced = rows.reduce<string | null>((m, r) => (r.synced_at && (!m || r.synced_at > m) ? r.synced_at : m), null)
    const actual = main.rows ? { spend: sum(rows, 'spend'), today: rows.filter(r => r.day === today).reduce((s2, r) => s2 + Number(r.spend), 0), synced } : null

    return {
      rates: rates(totalsAll, [...bySlot.values()]),
      volume,
      forecast,
      actual,
      series,
      charts,
      running,
      totals: Object.fromEntries(METRICS.map(f => [f, sum(rows, f)])) as Record<Metric, number>,
      perAccount: orderKey.split(',').filter(Boolean).map(id => Object.fromEntries(METRICS.map(f => [f, sum(main.rows ?? [], f, id)])) as Record<Metric, number>),
      bothSpend: sum(main.rows ?? [], 'spend'),
      cTotals: Object.fromEntries(METRICS.map(f => [f, sum(cSame, f)])) as Record<Metric, number>,
    }
  }, [main.rows, other.rows, pace.rows, paceMonth, period, cmp, today, curMonth, curYear, idsKey, orderKey])

  // Дані для експорту — те саме, що на екрані (період, кабінети, порівняння), але з точністю до центів
  const report = useMemo<MonthlyReport | null>(() => {
    if (!main.rows || (cmp && !other.rows)) return null
    const ids = idsKey.split(',')
    const year = isYear(period)
    const running = period === curMonth || period === curYear
    const rows = main.rows.filter(r => ids.includes(r.account_id))
    // Порівняння, поки період триває, — за ті самі дні (як у підсумках на екрані)
    const cRows = (other.rows ?? []).filter(r => ids.includes(r.account_id) && (!running || (year ? r.day.slice(5) <= today.slice(5) : true)))
    const slotOf = (d: string) => (year ? d.slice(5, 7) : d.slice(8, 10))
    const mb = bucket(rows, slotOf)
    const cb = bucket(cRows, slotOf)
    const lastMain = year ? (running ? Number(today.slice(5, 7)) : 12) : running ? Number(today.slice(8, 10)) : daysIn(period)
    const slots = running || year ? lastMain : Math.max(lastMain, cmp ? daysIn(cmp) : 0)
    const cmpLen = cmp ? (year ? 12 : daysIn(cmp)) : 0
    const out: MonthlyRow[] = []
    for (let i = 1; i <= slots; i++) {
      const k = String(i).padStart(2, '0')
      const inMain = i <= lastMain
      const cell = mb.get(k)
      const v = (f: Metric) => ids.reduce((s2, id) => s2 + (cell?.get(id)?.[f] ?? 0), 0)
      const day = `${period}-${k}`
      out.push({
        label: year ? MONTHS_NOM[i - 1][0].toUpperCase() + MONTHS_NOM[i - 1].slice(1) : `${k}.${period.slice(5, 7)}`,
        sub: year ? '' : WD.format(new Date(day + 'T00:00:00Z')),
        partial: inMain && (year ? `${period}-${k}` === curMonth : day === today),
        spend: inMain ? v('spend') : null,
        byAcc: ids.length > 1 ? ids.map(id => cell?.get(id)?.spend ?? 0) : [],
        impressions: inMain ? v('impressions') : 0,
        clicks: inMain ? v('link_clicks') : 0,
        cmpSpend: cmp && i <= cmpLen ? ids.reduce((s2, id) => s2 + (cb.get(k)?.get(id)?.spend ?? 0), 0) : null,
      })
    }
    const fc = view.forecast
    return {
      period,
      periodName: periodName(period),
      yearMode: year,
      scope: single ? (view.series[0]?.label ?? 'один кабінет') : acc === 'all' ? 'усі разом' : acc === 'cmp' ? 'усі, окремими колонками' : (view.series[0]?.label ?? 'один кабінет'),
      accounts: ids.length > 1 ? ids.map(id => `Кабінет ${order.indexOf(id) + 1}`) : [],
      compare: cmp ? { name: periodName(cmp), sameDays: running } : null,
      rows: out,
      forecast: fc ? { value: fc.value, perDay: fc.perDay, from: dm(fc.from), to: dm(fc.to), left: fc.left } : null,
      synced: view.actual?.synced ?? null,
      converted: isConverted(),
    }
  }, [main.rows, other.rows, period, cmp, idsKey, acc, today, curMonth, curYear, view.forecast, view.series, view.actual, order, single])

  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const [exportErr, setExportErr] = useState<string | null>(null)
  async function exportAs(fmt: ExportFormat) {
    if (!report) return
    const accPart = acc === 'all' ? '' : acc === 'cmp' ? '-kabinety-poruch' : `-kabinet-${order.indexOf(acc) + 1}`
    const file = `dynamika-meta-${period}${accPart}${cmp ? `-vs-${cmp}` : ''}.${fmt}`
    setExporting(fmt)
    setExportErr(null)
    try {
      const ex = await import('../lib/dynamicsExport')
      if (fmt === 'xlsx') await ex.exportMonthlyXlsx(report, file)
      else await ex.exportMonthlyPdf(report, file)
      logActivity(fmt === 'xlsx' ? 'export.xlsx' : 'export.pdf', null, { file, rows: report.rows.length })
    } catch (e) {
      setExportErr('Не вдалося сформувати файл: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setExporting(null)
    }
  }

  const t = view.totals
  const c = view.cTotals
  const ready = !!main.rows
  const cmpReady = !!cmp && !!other.rows
  const cmpLine = (f: Metric, fmt: (n: number) => string) =>
    cmpReady ? `${periodName(cmp)}${view.running ? ' (ті ж дні)' : ''}: ${fmt(c[f])}${c[f] ? ` · ${delta(t[f], c[f])}` : ''}` : null
  const name = periodName(period)
  const unit = isYear(period) ? 'по місяцях' : 'по днях'
  const cmpLabel = cmp ? periodName(cmp) : undefined
  const accIdx = order.indexOf(acc)
  const title = accIdx >= 0 || single ? (view.series[0]?.label ?? `Кабінет ${accIdx + 1}`) : acc === 'cmp' ? 'Кабінети Meta поруч' : 'Усі кабінети Meta'
  const split = acc === 'cmp' ? 'кабінети поруч' : accIdx >= 0 ? `лише кабінет ${accIdx + 1}` : 'з розбивкою за кабінетами'
  const pa = view.perAccount
  const byAcc = (f: Metric, fmt: (n: number) => string) => pa.map((v, i) => `К${i + 1}: ${fmt(v[f])}`).join(' · ')
  const cpm = (sp: number, im: number) => (im ? fmtMoney(Math.round((sp / im) * 100000) / 100) : '—')
  const cpc = (sp: number, cl: number) => (cl ? fmtMoney(Math.round((sp / cl) * 100) / 100) : '—')

  const rt = view.rates
  const vol = view.volume
  const fc = view.forecast
  const act = view.actual
  const fcName = isYear(period) ? `${period} року` : MONTHS_GEN[Number(period.slice(5, 7)) - 1]
  const rangeText = (r: readonly [number, number] | null, fmt: (n: number) => string) =>
    r ? `${fmt(r[0])} → ${fmt(r[1])} ${isYear(period) ? 'по місяцях' : 'по днях'}` : '\u00a0'
  const scope = single ? 'кабінет' : acc === 'cmp' || acc === 'all' ? 'усі кабінети' : `кабінет ${accIdx + 1}`

  return (
    <>
    <div className={'ds-top' + (view.running ? '' : ' solo')}>
      <section className="card ds-actual" aria-live="polite">
        <span className="ds-fc-label">Фактичні витрати за {isYear(period) ? `${period} рік` : MONTHS_NOM[Number(period.slice(5, 7)) - 1]}</span>
        <span className="ds-fc-value">{act ? usdC(act.spend) : '…'}</span>
        <span className="ds-act-sync"><Icon name="refresh" size={13} />{act?.synced ? `оновлено ${fmtDateTime(act.synced)}` : 'оновлюю…'}</span>
        <span className="muted small">{scope}{act && act.today > 0 && view.running ? ` · сьогодні ${usdC(act.today)}` : ''}</span>
      </section>
      {view.running && (
        <section className="card ds-forecast" aria-live="polite">
          <div className="ds-fc-main">
            <span className="ds-fc-label">Прогноз на кінець {fcName}</span>
            <span className="ds-fc-value">{fc ? `≈ ${usd0(Math.round(fc.value))}` : '…'}</span>
            <span className="muted small">{scope}</span>
          </div>
          {fc && (
            <p className="ds-fc-text">
              {fc.doneDays > 0 ? <>За {fmtNum(fc.doneDays)} {plural(fc.doneDays, 'день', 'дні', 'днів')}, що завершилися, витрачено <b>{usdC(fc.done)}</b></> : <>Перший день періоду</>}
              {fc.partial > 0 && <> (плюс {usdC(fc.partial)} за неповний {Number(today.slice(8, 10))} {MONTHS_GEN[Number(today.slice(5, 7)) - 1]})</>}.{' '}
              Попереду ще <b>{fmtNum(fc.left)} {plural(fc.left, 'день', 'дні', 'днів')}</b>. При темпі останнього повного тижня ({dm(fc.from)}–{dm(fc.to)}) — <b>{usd0(Math.round(fc.perDay))} на добу</b>{' '}
              — {isYear(period) ? `${period} рік` : MONTHS_NOM[Number(period.slice(5, 7)) - 1]} закриється приблизно на <b>{usd0(Math.round(fc.value))}</b>.
            </p>
          )}
        </section>
      )}
    </div>

    <section className="kpis ds-kpis" aria-label={`Ефективність за ${name.toLowerCase()}, ${scope}`}>
      <div className="kpi card">
        <span className="kpi-label">Покази</span>
        <span className="kpi-value">{ready ? big(vol.impressions) : '…'}</span>
        <span className="kpi-sub">{ready && vol.days ? `${fmtNum(Math.round(vol.impressions / vol.days))} / день · ${fmtNum(vol.days)} ${plural(vol.days, 'день', 'дні', 'днів')}` : '\u00a0'}</span>
      </div>
      <div className="kpi card">
        <span className="kpi-label">Кліки <span className="muted">· за посиланням</span></span>
        <span className="kpi-value">{ready ? big(vol.link_clicks) : '…'}</span>
        <span className="kpi-sub">{ready && vol.days ? `${fmtNum(Math.round(vol.link_clicks / vol.days))} / день · ${fmtNum(vol.days)} ${plural(vol.days, 'день', 'дні', 'днів')}` : '\u00a0'}</span>
      </div>
      <div className="kpi card">
        <span className="kpi-label">CTR <span className="muted">· кліки / покази</span></span>
        <span className="kpi-value">{ready && rt.ctr.value !== null ? pct2(rt.ctr.value) : '…'}</span>
        <span className="kpi-sub">{ready ? rangeText(rt.ctr.range, pct2) : '\u00a0'}</span>
      </div>
      <div className="kpi card">
        <span className="kpi-label">CPM <span className="muted">· за 1000 показів</span></span>
        <span className="kpi-value">{ready && rt.cpm.value !== null ? usdC(rt.cpm.value) : '…'}</span>
        <span className="kpi-sub">{ready ? rangeText(rt.cpm.range, usdC) : '\u00a0'}</span>
      </div>
      <div className="kpi card">
        <span className="kpi-label">CPC <span className="muted">· за клік</span></span>
        <span className="kpi-value">{ready && rt.cpc.value !== null ? usd3(rt.cpc.value) : '…'}</span>
        <span className="kpi-sub">{ready ? rangeText(rt.cpc.range, usd3) : '\u00a0'}</span>
      </div>
    </section>


    <section className="card">
      <div className="card-head ds-head">
        <h3>{title}, {curLabel()} <span className="muted small">· {unit}</span></h3>
        <div className="ds-controls">
          {ACC_VIEWS.length > 0 && (
            <div className="seg ds-acc" role="group" aria-label="Кабінети">
              {ACC_VIEWS.map(v => (
                <button key={v.id} type="button" className={acc === v.id ? 'on' : ''} aria-pressed={acc === v.id} title={v.title} onClick={() => setAcc(v.id)}>{v.label}</button>
              ))}
            </div>
          )}
          <PeriodPicker period={period} onChange={onPeriodChange} />
          <select className="ds-cmp" value={cmp} onChange={e => setCmp(e.target.value)} aria-label="Порівняти з періодом" disabled={acc === 'cmp'}
            title={acc === 'cmp' ? 'Порівняння періодів доступне в режимах «Разом» і «Кабінет N»' : undefined}>
            <option value="">{acc === 'cmp' ? 'Порівняння періодів вимкнене' : 'Без порівняння'}</option>
            {cmpOptions.map(p => <option key={p} value={p}>Порівняти з: {periodName(p).toLowerCase()}</option>)}
          </select>
          <ExportMenu
            busy={exporting}
            onPick={exportAs}
            formats={['xlsx', 'pdf']}
            title={report ? 'Завантажити місячний звіт з поточними фільтрами' : 'Дані ще завантажуються'}
            head={`${name}${acc === 'all' ? '' : ` · ${acc === 'cmp' ? 'кабінети поруч' : `кабінет ${accIdx + 1}`}`}${cmp ? ` · порівняння з ${periodName(cmp).toLowerCase()}` : ''}`}
            notes={{
              xlsx: `Таблиця ${unit} з підсумками: витрати, покази, кліки, CTR, CPM, CPC${cmp ? ' і порівняння' : ''}`,
              pdf: 'Одна сторінка для друку чи надсилання: підсумки зверху, таблиця нижче',
            }}
          />
          {acc === 'cmp' && (
            <span className="ds-cmp-hint muted small">
              У режимі «Кабінети поруч» порівняння з іншим періодом недоступне — оберіть «Разом» або окремий кабінет.
            </span>
          )}
        </div>
      </div>

      <div className="ds-stats" aria-busy={main.loading && !ready}>
        <div className="ds-stat">
          <span className="ds-stat-label" title="Гроші, які Meta списала в ці дні, незалежно від того, коли стартувала РК">Фактичні витрати · {name.toLowerCase()}</span>
          <span className="ds-stat-value">{ready ? fmtMoneyCents(t.spend) : '…'}</span>
          <span className="ds-stat-sub">{!ready ? ' ' : single ? ' ' : accIdx >= 0 ? `${view.bothSpend ? Math.round((t.spend / view.bothSpend) * 100) : 0}% від усіх кабінетів` : byAcc('spend', v => usd0(Math.round(v)))}</span>
          {cmp && <span className="ds-stat-cmp">{cmpLine('spend', n => usd0(Math.round(n))) ?? 'Порівняння…'}</span>}
        </div>
        <div className="ds-stat">
          <span className="ds-stat-label">Покази</span>
          <span className="ds-stat-value">{ready ? fmtNum(t.impressions) : '…'}</span>
          <span className="ds-stat-sub">{!ready ? ' ' : acc === 'cmp' ? byAcc('impressions', fmtNum) : `CPM ${cpm(t.spend, t.impressions)}`}</span>
          {ready && acc === 'cmp' && <span className="ds-stat-sub">CPM {pa.map((v, i) => `К${i + 1} ${cpm(v.spend, v.impressions)}`).join(' · ')}</span>}
          {cmp && <span className="ds-stat-cmp">{cmpLine('impressions', fmtNum) ?? 'Порівняння…'}</span>}
        </div>
        <div className="ds-stat">
          <span className="ds-stat-label">Кліки за посиланням</span>
          <span className="ds-stat-value">{ready ? fmtNum(t.link_clicks) : '…'}</span>
          <span className="ds-stat-sub">{!ready ? ' ' : acc === 'cmp' ? byAcc('link_clicks', fmtNum) : `CTR ${pct(t.link_clicks, t.impressions)} · CPC ${cpc(t.spend, t.link_clicks)}`}</span>
          {ready && acc === 'cmp' && <span className="ds-stat-sub">CPC {pa.map((v, i) => `К${i + 1} ${cpc(v.spend, v.link_clicks)}`).join(' · ')}</span>}
          {cmp && <span className="ds-stat-cmp">{cmpLine('link_clicks', fmtNum) ?? 'Порівняння…'}</span>}
        </div>
      </div>

      <StackedColumnChart
        data={view.charts.spend.data}
        compare={view.charts.spend.compare}
        compareLabel={cmpLabel}
        series={view.series}
        grouped={acc === 'cmp'}
        height={260}
        format={usd0}
        emptyText={main.loading ? 'Завантаження з Meta…' : 'Немає витрат за цей період'}
        ariaLabel={`Витрати Meta ${unit} за ${name} ${split}${cmpLabel ? `, порівняння з ${cmpLabel}` : ''}`}
      />

      <div className="ds-sub">
        <div>
          <h4>Покази</h4>
          <StackedColumnChart
            data={view.charts.impressions.data}
            compare={view.charts.impressions.compare}
            series={view.series}
            grouped={acc === 'cmp'}
            height={170}
            legend={false}
            format={n => fmtNum(n)}
            tickFormat={compact}
            emptyText={main.loading ? 'Завантаження…' : 'Немає показів'}
            ariaLabel={`Покази ${unit} за ${name}, ${split}`}
          />
        </div>
        <div>
          <h4>Кліки за посиланням</h4>
          <StackedColumnChart
            data={view.charts.link_clicks.data}
            compare={view.charts.link_clicks.compare}
            series={view.series}
            grouped={acc === 'cmp'}
            height={170}
            legend={false}
            format={n => fmtNum(n)}
            tickFormat={compact}
            emptyText={main.loading ? 'Завантаження…' : 'Немає кліків'}
            ariaLabel={`Кліки за посиланням ${unit} за ${name}, ${split}`}
          />
        </div>
      </div>
      {exportErr && <p className="notice err ds-note">{exportErr}</p>}
      {(main.error || other.error) && (
        <p className="muted small ds-note">Не вдалося оновити з Meta: {main.error ?? other.error}{main.rows ? ' · показано збережені дані' : ''}</p>
      )}
    </section>
    </>
  )
}
