import { useMemo, useState } from 'react'
import ExportMenu, { type ExportFormat } from './ExportMenu'
import { logActivity } from '../lib/activity'
import { monthLabel } from '../lib/format'
import type { WeeklyReport } from '../lib/dynamicsExport'
import type { Launch } from '../types'
import { BUDGET_CATEGORIES, budgetCategory, type BudgetCategory } from '../lib/budget'
import { useAdsetSpend } from '../lib/adsetSpend'
import { kyivDay, useDailySpend } from '../lib/accountSpend'
import { useMyAccess } from '../lib/myAccess'
import { fmtMoneyCents } from '../lib/format'
import { curLabel, displayCurrency, ratesLoaded, useMoneyVersion } from '../lib/money'

const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня']
const MONTHS_NOM = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень']
const MONTHS_LOC = ['січні', 'лютому', 'березні', 'квітні', 'травні', 'червні', 'липні', 'серпні', 'вересні', 'жовтні', 'листопаді', 'грудні']

const NUM = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = (n: number) => NUM.format(n)
const uah = (n: number) => `${NUM.format(n)} ₴`

const DAY = 86_400_000
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`
const monthIdx = (iso: string) => Number(iso.slice(5, 7)) - 1
/** «+ 30 листопада» / «+ 28–30 листопада» — дні тижня поза обраним місяцем. */
function extraDays(days: string[]) {
  if (!days.length) return null
  const a = Number(days[0].slice(8, 10)), b = Number(days[days.length - 1].slice(8, 10))
  return `+ ${a === b ? a : `${a}–${b}`} ${MONTHS_GEN[monthIdx(days[0])]}`
}

interface Week {
  n: number
  start: string
  end: string
  outside: string[] // дні тижня поза місяцем
  partial: boolean // тиждень триває зараз
  future: boolean // тиждень ще не почався
}

/** all/inMonth — у валюті показу, uah/uahIn — у гривні за курсом НБУ на день кожної витрати */
type Cell = { all: number; inMonth: number; uah: number; uahIn: number }

/** Розділ «Тижні × тип бюджету»: витрати по календарних тижнях пн–нд обраного місяця у валюті показу й у гривнях. */
export default function BudgetWeeks({ period, launches }: { period: string; launches: Launch[] }) {
  const isMonth = /^\d{4}-\d{2}$/.test(period)
  const month = isMonth ? period : null
  const data = useAdsetSpend(month)
  // Звірка з кабінетами — лише з повним доступом (обмеженому учаснику суми кабінетів не видно)
  const limited = useMyAccess().limited
  const daily = useDailySpend(limited ? null : month)
  const today = kyivDay()
  useMoneyVersion()
  const cur = displayCurrency()
  /** Другий рядок у гривнях — лише коли суми показано не в гривні і курси НБУ вже завантажені. */
  const showUah = cur !== 'UAH' && ratesLoaded()

  const table = useMemo(() => {
    if (!month || !data.rows || !data.since || !data.until) return null
    // Група → тип бюджету: з запуску в базі; якщо групи там немає — за префіксом назви групи чи кампанії
    const typeOf = new Map<string, string | null>()
    for (const l of launches) if (l.adset_id && !typeOf.has(l.adset_id)) typeOf.set(l.adset_id, l.campaign_type)
    const catCache = new Map<string, BudgetCategory>()
    const catOf = (id: string, name: string | null, campaign: string | null): BudgetCategory => {
      let c = catCache.get(id)
      if (c) return c
      const t = typeOf.get(id)
      c = t ? budgetCategory(t) : budgetCategory((name ?? '').split(' / ')[0])
      if (c === 'other' && !t) c = budgetCategory(campaign)
      catCache.set(id, c)
      return c
    }

    const weeks: Week[] = []
    for (let s = data.since, n = 1; s <= data.until; s = addDays(s, 7), n++) {
      const e = addDays(s, 6)
      const outside: string[] = []
      for (let d = s; d <= e; d = addDays(d, 1)) if (d.slice(0, 7) !== month) outside.push(d)
      weeks.push({ n, start: s, end: e, outside, partial: e >= today && s <= today, future: s > today })
    }
    const cells = new Map<BudgetCategory, Cell[]>()
    const empty = (): Cell => ({ all: 0, inMonth: 0, uah: 0, uahIn: 0 })
    const totals: Cell[] = weeks.map(empty)
    for (const r of data.rows) {
      const w = Math.floor((Date.parse(r.day) - Date.parse(data.since)) / (7 * DAY))
      if (w < 0 || w >= weeks.length) continue
      const cat = catOf(r.adset_id, r.adset_name, r.campaign_name)
      if (!cells.has(cat)) cells.set(cat, weeks.map(empty))
      const inMonth = r.day.slice(0, 7) === month
      for (const c of [cells.get(cat)![w], totals[w]]) {
        const u = r.spend_uah ?? 0
        c.all += r.spend
        c.uah += u
        if (inMonth) { c.inMonth += r.spend; c.uahIn += u }
      }
    }
    const rows = BUDGET_CATEGORIES.filter(c => cells.get(c.key)?.some(x => x.all > 0)).map(c => ({
      ...c,
      cells: cells.get(c.key)!,
      month: cells.get(c.key)!.reduce((s, x) => s + x.inMonth, 0),
      monthUah: cells.get(c.key)!.reduce((s, x) => s + x.uahIn, 0),
    }))
    const monthTotal = totals.reduce((s, x) => s + x.inMonth, 0)
    const monthUah = totals.reduce((s, x) => s + x.uahIn, 0)
    const before = weeks.length ? totals[0].all - totals[0].inMonth : 0
    const after = weeks.length > 1 ? totals[weeks.length - 1].all - totals[weeks.length - 1].inMonth : 0
    return { weeks, rows, totals, monthTotal, monthUah, before, after }
  }, [month, data.rows, data.since, data.until, launches, today])

  // Звірка з денним розрізом по кабінетах — лише завершені дні місяця (сьогоднішні дані Meta ще змінюються)
  const check = useMemo(() => {
    if (limited || !month || !data.rows || !daily.rows) return null
    const done = (d: string) => d.slice(0, 7) === month && d < today
    const byAdsets = data.rows.filter(r => done(r.day)).reduce((s, r) => s + r.spend, 0)
    const byDays = daily.rows.filter(r => done(r.day)).reduce((s, r) => s + Number(r.spend), 0)
    if (!byDays && !byAdsets) return null
    return { byAdsets, diff: Math.round((byAdsets - byDays) * 100) / 100 }
  }, [month, data.rows, daily.rows, today, limited])

  // Дані для експорту — та сама таблиця, що на екрані
  const report = useMemo<WeeklyReport | null>(() => {
    if (!month || !table || !table.rows.length) return null
    const nom = MONTHS_NOM[monthIdx(`${month}-01`)]
    const notes = ['Колонки — справжні календарні тижні пн–нд. «Разом» — лише дні обраного місяця.']
    if (table.before > 0) notes.push(`Перший тиждень захоплює ${extraDays(table.weeks[0].outside)!.slice(2)} — ${fmtMoneyCents(table.before)} з попереднього місяця не входять у «Разом».`)
    if (table.after > 0) notes.push(`Останній тиждень заходить у наступний місяць — ${fmtMoneyCents(table.after)} не входять у «Разом».`)
    if (table.weeks.some(w => w.partial)) notes.push('Тиждень з позначкою «неповний» ще триває — суми зростатимуть.')
    if (table.weeks.some(w => w.future)) notes.push('Тижні з позначкою «попереду» ще не почалися.')
    if (check && Math.abs(check.diff) >= 0.01) notes.push(`Підсумок за завершені дні відрізняється від денного розрізу по кабінетах на ${fmtMoneyCents(Math.abs(check.diff))}${Math.abs(check.diff) < 1 ? ' — округлення Meta по групах' : ' — дані Meta ще оновлюються'}.`)
    if (showUah) notes.push(`Гривня — за офіційним курсом НБУ на день кожної витрати (у середньому ${avgRate(table.monthUah, table.monthTotal)} ₴/${curLabel(cur)} за ${nom}).`)
    else notes.push('Суми — у гривні за офіційним курсом НБУ на день кожної витрати.')
    notes.push('Тип бюджету — з запуску в застосунку за ID групи; для груп, яких там немає, — за назвою групи в кабінеті.')
    return {
      month,
      monthName: monthLabel(month, true),
      nom,
      currency: cur,
      avgRate: showUah && table.monthTotal ? table.monthUah / table.monthTotal : null,
      weeks: table.weeks.map(w => ({
        n: w.n,
        range: `${dm(w.start)}–${dm(w.end)}`,
        note: [extraDays(w.outside), w.partial ? 'неповний' : w.future ? 'попереду' : null].filter(Boolean).join(' · '),
        split: w.outside.length > 0,
        future: w.future,
      })),
      rows: table.rows.map(r => ({ label: r.label, cells: r.cells.map(c => c.all), total: r.month })),
      totals: table.totals.map(c => c.all),
      totalsIn: table.totals.map(c => c.inMonth),
      monthTotal: table.monthTotal,
      uah: showUah ? {
        rows: table.rows.map(r => ({ cells: r.cells.map(c => c.uah), total: r.monthUah })),
        totals: table.totals.map(c => c.uah),
        totalsIn: table.totals.map(c => c.uahIn),
        monthTotal: table.monthUah,
      } : null,
      notes,
    }
  }, [month, table, check, cur, showUah])

  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const [exportErr, setExportErr] = useState<string | null>(null)
  async function exportAs(fmt: ExportFormat) {
    if (!report) return
    const file = `tyzhni-biudzhet-${report.month}.${fmt}`
    setExporting(fmt)
    setExportErr(null)
    try {
      const ex = await import('../lib/dynamicsExport')
      if (fmt === 'xlsx') await ex.exportWeeklyXlsx(report, file)
      else await ex.exportWeeklyPdf(report, file)
      logActivity(fmt === 'xlsx' ? 'export.xlsx' : 'export.pdf', null, { file, rows: report.rows.length })
    } catch (e) {
      setExportErr('Не вдалося сформувати файл: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setExporting(null)
    }
  }

  if (!month) {
    return (
      <section className="card bw">
        <div className="bw-head"><h2>Тижні × тип бюджету</h2></div>
        <p className="muted">Тижневий розріз будується для місяця — оберіть місяць угорі.</p>
      </section>
    )
  }

  const mi = monthIdx(`${month}-01`)
  const loc = MONTHS_LOC[mi]
  const nom = MONTHS_NOM[mi]
  return (
    <section className="card bw" aria-labelledby="bw-title">
      <div className="bw-head">
        <div className="bw-title">
          <h2 id="bw-title">Тижні × тип бюджету</h2>
          <p className="muted small">{showUah ? `${curLabel(cur)} зверху, гривня під ним за курсом НБУ на день витрат` : 'у гривні за курсом НБУ на день витрат'} · колонки — справжні календарні тижні, «Разом» — лише {nom}</p>
        </div>
        {report && (
          <ExportMenu
            busy={exporting}
            onPick={exportAs}
            formats={['xlsx', 'pdf']}
            label="Експорт тижнів"
            title="Завантажити тижневий звіт за типами бюджету"
            head={`Тижні × тип бюджету · ${report.monthName}`}
            notes={{
              xlsx: showUah ? `Дві таблиці — у ${curLabel(cur)} і в гривнях — з підсумками по тижнях і за місяць` : 'Таблиця з підсумками по тижнях і за місяць',
              pdf: showUah ? 'Одна сторінка: обидві таблиці й пояснення до тижнів на межі місяця' : 'Одна сторінка: таблиця й пояснення до тижнів на межі місяця',
            }}
          />
        )}
      </div>
      {exportErr && <div className="notice err">{exportErr}</div>}

      {data.error && <div className="notice err">{data.error}</div>}
      {!data.error && !table && <p className="muted bw-loading">Завантажую витрати по групах оголошень з Meta…</p>}
      {table && !table.rows.length && <p className="muted">За {nom} витрат ще немає.</p>}

      {table && table.rows.length > 0 && (
        <>
          <div className="bw-scroll">
            <table className="bw-table">
              <thead>
                <tr>
                  <th scope="col" className="bw-type">Тип бюджету</th>
                  {table.weeks.map(w => (
                    <th scope="col" key={w.start}>
                      <span className="bw-wk">{w.n}-й тиждень</span>
                      <span className="bw-range">{dm(w.start)}–{dm(w.end)}</span>
                      <span className="bw-note">{[extraDays(w.outside), w.partial ? 'неповний' : w.future ? 'попереду' : null].filter(Boolean).join(' · ') || ' '}</span>
                    </th>
                  ))}
                  <th scope="col">
                    <span className="bw-wk">Разом</span>
                    <span className="bw-range">лише {nom}</span>
                    <span className="bw-note">{' '}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {table.rows.map(r => (
                  <tr key={r.key}>
                    <th scope="row" className="bw-type"><span className="bw-dot" style={{ background: r.color }} />{r.label}</th>
                    {r.cells.map((c, i) => <Num key={i} c={c} split={table.weeks[i].outside.length > 0} loc={loc} future={table.weeks[i].future} showUah={showUah} />)}
                    <td className="bw-sum"><b>{money(r.month)}</b>{showUah && <span className="bw-uah">{uah(r.monthUah)}</span>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" className="bw-type">Загальний підсумок</th>
                  {table.totals.map((c, i) => <Num key={i} c={c} split={table.weeks[i].outside.length > 0} loc={loc} future={table.weeks[i].future} showUah={showUah} />)}
                  <td className="bw-sum"><b>{money(table.monthTotal)}</b>{showUah && <span className="bw-uah">{uah(table.monthUah)}</span>}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <p className="muted small bw-foot">
            Колонки — справжні календарні тижні пн–нд.
            {table.before > 0 && <> Перший тиждень захоплює {extraDays(table.weeks[0].outside)!.slice(2)} і приносить {fmtMoneyCents(table.before)} з попереднього місяця — у колонці «Разом» їх немає, там лише {nom}.</>}
            {table.after > 0 && <> Останній тиждень заходить у наступний місяць ({fmtMoneyCents(table.after)}) — у «Разом» ці дні теж не входять.</>}
            {check && (Math.abs(check.diff) < 0.01
              ? <> Підсумок за завершені дні збігається з денним розрізом по кабінетах до копійки.</>
              : Math.abs(check.diff) < 1
                ? <> Підсумок за завершені дні відрізняється від денного розрізу на {fmtMoneyCents(Math.abs(check.diff))} — округлення Meta по групах.</>
                : <> Підсумок за завершені дні відрізняється від денного розрізу на {fmtMoneyCents(Math.abs(check.diff))} — дані Meta ще оновлюються, перевірте пізніше.</>)}
            {showUah && <>{' '}У гривні — {uah(table.monthUah)} за офіційним курсом НБУ на день кожної витрати (у середньому {avgRate(table.monthUah, table.monthTotal)} ₴/{curLabel(cur)}).</>}
            {' '}Тип бюджету — з запуску в застосунку за ID групи, а для груп, яких там немає, — за назвою групи в кабінеті.
          </p>
        </>
      )}
    </section>
  )
}

const avgRate = (uahSum: number, sum: number) => (sum ? NUM.format(uahSum / sum) : '—')

function Num({ c, split, loc, future, showUah }: { c: Cell; split: boolean; loc: string; future: boolean; showUah: boolean }) {
  if (future) return <td><span className="bw-usd muted">—</span></td>
  return (
    <td>
      <span className="bw-usd">{money(c.all)}</span>
      {showUah && <span className="bw-uah">{uah(c.uah)}</span>}
      {split && c.all > 0 && <span className="bw-in">у {loc} {money(c.inMonth)}</span>}
    </td>
  )
}
