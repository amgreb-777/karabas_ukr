import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { useMyAccess } from '../lib/myAccess'
import type { Launch, LaunchDraft } from '../types'
import { metaShort, showEnd } from '../lib/metaStatus'
import { urlKey } from '../lib/urlSearch'
import { parseTerms, termMatches } from '../lib/search'
import { capacityOf, eventPerTicket, fillOf, fmtPct, reservedOf, salesByEvent, showsOf, soldOf, ticketTotals } from '../lib/tickets'
import { curLabel, displayCurrency, nativeLaunch } from '../lib/money'
import { adsManagerUrl, daysUntil, download, eventTimeSource, fmtDate, fmtDateTime, fmtNum, fmtMoney, fmtMoneyCents, launchNo, monthKey, monthLabel, needsReport, toCsv, todayISO } from '../lib/format'
import { Icon } from '../components/Icon'
import LaunchEditor from '../components/LaunchEditor'
import ReportButton from '../components/ReportButton'
import type { ReportsApi } from '../lib/useReports'
import { logActivity, type SpendReport, type SyncReport } from '../lib/activity'
import SpendReportDialog from '../components/SpendReport'
import SyncReportDialog from '../components/SyncReport'
import { cardHref, hasCard } from '../lib/launchCard'
import { budgetOf, flight, InfoBar } from '../components/InfoBar'
import ExportMenu, { type ExportFormat } from '../components/ExportMenu'
import PaymentsDialog from '../components/Payments'
import { groupLabel, launchYear, sourceGroup, sourceGroups, useSheets } from '../lib/sheets'
import { CHECK_COLS, checkBad, checkIssues, launchChecks, type Check } from '../lib/checklist'
import { fmtPay, fmtPayNative, PAY_LABEL, PAY_SHORT, payAmount, payAmountNative, payState, paySums, usePayments, type PayState } from '../lib/payments'

type SortKey = 'row_no' | 'event_date' | 'start_date' | 'city' | 'event_name' | 'campaign_type' | 'daily_budget' | 'total_budget' | 'spent_usd' | 'tickets_sold' | 'hall_capacity' | 'fill' | 'status'
  | 'meta_status' | 'first_impression_date' | 'show_end' | 'event_time'
type Period = 'all' | 'upcoming' | 'past'

/** Розділ «Запуски» показує лише таблицю цього року (попередні роки — на дашборді). */

/** Перехід з дашборду: відкрити конкретний запуск або таблицю з готовими фільтрами. */
export interface LaunchesIntent {
  openId?: number
  status?: string
  period?: Period
  flag?: '' | 'not_launched' | 'not_reported'
  /** Фільтри дашборда, які переносяться в таблицю */
  src?: string
  type?: string
  city?: string
  /** Місяць запуску (yyyy-mm) */
  startMonth?: string
  /** Перехід кнопкою з дашборда: рік і кількість запусків, які там було видно */
  fromDashboard?: { year: string; count: number }
  /** Фільтри дашборда, яких немає в таблиці (події, кілька міст, країни): точний набір запусків і їхні підписи */
  scope?: { ids: number[]; labels: string[] }
}

interface Props {
  rows: Launch[]
  loading: boolean
  canEdit: boolean
  update: (id: number, p: LaunchDraft) => Promise<Launch>
  updateMany: (ids: number[], p: LaunchDraft) => Promise<void>
  create: (d: LaunchDraft) => Promise<Launch>
  remove: (id: number) => Promise<void>
  reports: ReportsApi
  reload?: () => Promise<void> | void
  intent?: LaunchesIntent | null
}

const PAGE_SIZES = [25, 50, 100, 200]

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem('launches-prefs') || '{}')
  } catch {
    return {}
  }
}

/** Сеанси події: «12:00, 15:00» → ['12:00', '15:00']. */
/** «877 місць × 2 покази = 1 754 місць» або «877 місць». */
const capText = (r: Launch) => {
  const n = showsOf(r)
  return n > 1 ? `${fmtNum(r.hall_capacity)} місць × ${n} ${n < 5 ? 'покази' : 'показів'} = ${fmtNum(capacityOf(r))} місць` : `${fmtNum(r.hall_capacity)} місць`
}
const sessionTimes = (r: Launch) => (r.event_time ?? '').split(',').map(t => t.trim()).filter(t => /^\d{2}:\d{2}$/.test(t))
/** Сортування на телефоні (там немає заголовків таблиці). */
const SORT_SM: [string, string][] = [
  ['row_no:-1', 'Спершу нові запуски'],
  ['event_date:1', 'Дата й час події: найближчі'],
  ['event_date:-1', 'Дата й час події: найпізніші'],
  ['event_time:1', 'Час події: ранні спершу'],
  ['event_time:-1', 'Час події: пізні спершу'],
  ['spent_usd:-1', 'Найбільші витрати'],
  ['tickets_sold:-1', 'Найбільше продано квитків'],
  ['fill:-1', 'Найбільша заповненість залу'],
]
const TIME_PERIODS: Record<string, string> = { day: 'денні (до 17:00)', evening: 'вечірні (від 17:00)', none: 'без часу' }
function matchTime(r: Launch, f: string) {
  const ts = sessionTimes(r)
  if (f === 'none') return ts.length === 0
  if (f === 'day') return ts.some(t => t < '17:00')
  if (f === 'evening') return ts.some(t => t >= '17:00')
  return ts.includes(f)
}

export default function Launches({ rows: allRows, loading, canEdit, update, updateMany, create, remove, reports, reload, intent }: Props) {
  // Синхронізація всього простору (таблиці, продажі, витрати) — лише учасникам з повним доступом до запусків
  const canSync = canEdit && !useMyAccess().limited
  // Рік запуску (за датою старту РК): за замовчуванням поточний, якщо він є в даних, інакше — останній; '' — усі роки
  const years = useMemo(() => [...new Set(allRows.map(launchYear))].sort((a, b) => b - a), [allRows])
  const [yearSel, setYearSel] = useState<string | null>(intent?.fromDashboard ? intent.fromDashboard.year : null)
  const thisYear = new Date().getFullYear()
  const year = yearSel ?? String(years.includes(thisYear) || !years.length ? thisYear : years[0])
  const rows = useMemo(() => (year ? allRows.filter(r => String(launchYear(r)) === year) : allRows), [allRows, year])
  const srcGroups = useMemo(() => sourceGroups(allRows), [allRows])
  const sheets = useSheets()
  const yearTitle = year ? `Запуски ${year}` : 'Усі роки'
  const [syncing, setSyncing] = useState(false)
  const [spendReport, setSpendReport] = useState<SpendReport | null>(null)
  const [sheetSync, setSheetSync] = useState(false)
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null)
  const [salesSync, setSalesSync] = useState(false)
  const lastSales = useMemo(() => rows.reduce<string | null>((m, r) => (r.tickets_synced_at && (!m || r.tickets_synced_at > m) ? r.tickets_synced_at : m), null), [rows])
  const lastSync = useMemo(() => rows.reduce<string | null>((m, r) => (r.spent_synced_at && (!m || r.spent_synced_at > m) ? r.spent_synced_at : m), null), [rows])
  const prefs = useMemo(loadPrefs, [])
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<string>(intent?.status ?? (intent?.openId ? '' : prefs.status ?? ''))
  const [type, setType] = useState<string>(intent?.type ?? (intent?.fromDashboard ? '' : prefs.type ?? ''))
  const [city, setCity] = useState<string>(intent?.city ?? '')
  const [srcSel, setSrc] = useState<string>(intent?.src ?? (intent?.openId || intent?.flag !== undefined ? '' : prefs.src ?? ''))
  // Збережена таблиця, якої вже немає в даних, не фільтрує
  const src = srcGroups.some(([g]) => g === srcSel) ? srcSel : ''
  const [month, setMonth] = useState<string>('')
  const [startMonth, setStartMonth] = useState<string>(intent?.startMonth ?? '')
  /** Банер «відкрито з дашборда» — доки користувач його не закрив */
  const [fromDash, setFromDash] = useState(intent?.fromDashboard ?? null)
  /** Фільтри дашборда без відповідника в таблиці — переносимо як точний набір запусків */
  const [scope, setScope] = useState(() => (intent?.scope ? { ids: new Set(intent.scope.ids), labels: intent.scope.labels } : null))
  /** Час події: '' — будь-який, day / evening / none — період, «18:00» — точний час сеансу. */
  const [etime, setEtime] = useState<string>('')
  const [hasRep, setHasRep] = useState<'' | 'with' | 'without'>('')
  const [period, setPeriod] = useState<Period>(intent?.period ?? (intent?.openId ? 'all' : prefs.period ?? 'all'))
  const [flag, setFlag] = useState<'' | 'not_launched' | 'not_reported'>(intent?.flag ?? '')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(prefs.sort ?? { key: 'row_no', dir: -1 })
  const [pageSize, setPageSize] = useState<number>(prefs.pageSize ?? 50)
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<Launch | 'new' | null>(null)
  const [newSeed, setNewSeed] = useState<LaunchDraft | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const [showFilters, setShowFilters] = useState(false)
  const payCfg = usePayments()
  /** Фільтр оплати: due — не оплачено або рахунок виставлено */
  const [payF, setPayF] = useState<'' | 'due' | PayState>('')
  const [showPay, setShowPay] = useState(false)
  /** Вигляд: звичайна таблиця або автоматичний чекліст запусків */
  const [view, setView] = useState<'table' | 'check'>(prefs.view === 'check' ? 'check' : 'table')
  /** Фільтр чекліста: issues — є чого бракує або розбіжність, bad — лише червоні розбіжності */
  const [chkF, setChkF] = useState<'' | 'issues' | 'bad'>('')

  // Рядок, з якого відкрили редактор: після закриття фокус повертається на нього (для роботи з клавіатури)
  const opener = useRef<HTMLElement | null>(null)
  const openRow = (r: Launch, el: HTMLElement) => { opener.current = el; setEditing(r) }
  /** Enter або пробіл на самому рядку відкриває редактор; клавіші у вкладених кнопках і полях рядок не чіпає */
  const rowKey = (r: Launch) => (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    openRow(r, e.currentTarget)
  }
  useEffect(() => {
    if (editing !== null || !opener.current) return
    const el = opener.current
    opener.current = null
    if (el.isConnected) el.focus({ preventScroll: true })
  }, [editing])

  // Відкрити запуск, обраний на дашборді, щойно він є в даних
  const opened = useRef<LaunchesIntent | null>(null)
  useEffect(() => {
    if (opened.current === intent || !intent?.openId) return
    const r = allRows.find(x => x.id === intent.openId)
    if (r) {
      opened.current = intent
      if (year && String(launchYear(r)) !== year) setYearSel(String(launchYear(r)))
      setEditing(r)
    }
  }, [allRows, intent, year])

  useEffect(() => {
    try {
      localStorage.setItem('launches-prefs', JSON.stringify({ status, type, period, sort, pageSize, src: srcSel, view }))
    } catch { /* ignore */ }
  }, [status, type, period, sort, pageSize, srcSel, view])

  useEffect(() => setPage(0), [year, q, scope, chkF, status, type, city, month, startMonth, etime, hasRep, period, flag, sort, pageSize, src, payF])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2600)
    return () => clearTimeout(t)
  }, [toast])

  const types = useMemo(() => uniq(rows.map(r => r.campaign_type)), [rows])
  const cities = useMemo(() => uniq(rows.map(r => r.city)), [rows])
  const events = useMemo(() => uniq(rows.map(r => r.event_name)), [rows])
  const today = todayISO()
  /** Автоматичний чекліст кожного запуску року */
  const checks = useMemo(() => new Map(rows.map(r => [r.id, launchChecks(r, today)])), [rows, today])
  /** Чи проходить рядок усі фільтри; skip — фільтр, який не враховувати (для варіантів цього ж фільтра). */
  const passes = useMemo(() => {
    const terms = parseTerms(q)
    return (r: Launch, skip?: Facet) => {
      if (scope && !scope.ids.has(r.id)) return false
      if (chkF) {
        const cs = checks.get(r.id) ?? []
        if (!(chkF === 'bad' ? checkBad(cs) : checkIssues(cs)).length) return false
      }
      if (status && r.status !== status) return false
      if (src && sourceGroup(r.source) !== src) return false
      if (skip !== 'type' && type && r.campaign_type !== type) return false
      if (skip !== 'city' && city && r.city !== city) return false
      if (skip !== 'month' && month && monthKey(r.event_date) !== month) return false
      if (skip !== 'startMonth' && startMonth && monthKey(r.start_date) !== startMonth) return false
      if (skip !== 'etime' && etime && !matchTime(r, etime)) return false
      if (hasRep && (reports.byLaunch.get(r.id)?.length ? 'with' : 'without') !== hasRep) return false
      if (period === 'upcoming' && !(r.event_date && r.event_date >= today)) return false
      if (period === 'past' && !(r.event_date && r.event_date < today)) return false
      if (flag === 'not_launched' && r.is_launched) return false
      if (payF && payCfg.enabled) {
        const ps = payState(r)
        if (payF === 'due' ? ps !== 'unpaid' && ps !== 'invoiced' : ps !== payF) return false
      }
      if (flag === 'not_reported' && (r.is_reported || !r.is_launched || !needsReport(r))) return false
      if (terms.length) {
        const hay = [launchNo(r), r.event_name, r.city, r.venue, r.campaign_type, r.adset_id, r.note, r.event_url, urlKey(r.event_url), r.brief].join(' ').toLowerCase()
        // Умови через кому — мають збігтися всі. Посилання шукаємо з нормалізацією
        // (мова, /order/, параметри, слеш, піддомен karabas.com), дату — за датою події.
        if (!terms.every(t => termMatches(t, hay, r.event_url, r.event_date))) return false
      }
      return true
    }
  }, [q, scope, chkF, checks, status, src, type, city, month, startMonth, etime, hasRep, reports.byLaunch, period, flag, today, payF, payCfg.enabled])
  // Варіанти кожного фільтра — лише ті, що існують серед запусків, які проходять УСІ ІНШІ фільтри
  // («Майбутні» → у «Місяць запуску» лише місяці, коли запускали ще не минулі події). Поруч — кількість запусків.
  const facets = useMemo(() => {
    const c: Record<Facet, Map<string, number>> = { type: new Map(), city: new Map(), month: new Map(), startMonth: new Map(), etime: new Map() }
    const add = (k: Facet, v: string | null) => { if (v) c[k].set(v, (c[k].get(v) ?? 0) + 1) }
    for (const r of rows) {
      if (passes(r, 'type')) add('type', r.campaign_type)
      if (passes(r, 'city')) add('city', r.city)
      if (passes(r, 'month')) add('month', monthKey(r.event_date))
      if (passes(r, 'startMonth')) add('startMonth', monthKey(r.start_date))
      if (passes(r, 'etime')) for (const t of sessionTimes(r)) add('etime', t)
    }
    return c
  }, [rows, passes])
  /** Варіанти фільтра з кількістю; вибране значення лишається у списку (з 0), щоб його було видно й можна було зняти. */
  const optionsOf = (k: Facet, selected: string): [string, number][] => {
    const m = new Map(facets[k])
    if (selected && !m.has(selected) && (k !== 'etime' || /^\d/.test(selected))) m.set(selected, 0)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'uk'))
  }
  const typeOptions = optionsOf('type', type)
  const cityOptions = optionsOf('city', city)
  const months = optionsOf('month', month)
  const startMonths = optionsOf('startMonth', startMonth)
  const timeOptions = optionsOf('etime', etime)
  /** Активний запуск — зелена смужка; подія сьогодні — жовтий фон; подія минула — затемнено. */
  const rowCls = (r: Launch) => [
    r.status === 'в показе' && 'is-active',
    r.event_date === today ? 'is-today' : r.event_date && r.event_date < today ? 'is-past' : '',
  ].filter(Boolean).join(' ')

  const filtered = useMemo(() => {
    const out = rows.filter(r => passes(r))
    const { key, dir } = sort
    // Похідні значення для сортування: коротка мітка Meta і дата кінця показів (план або факт)
    // Дата події сортується разом із часом першого сеансу; час — лише за годиною, а однакові — за датою
    const val = (r: Launch): string | number | null =>
      key === 'show_end' ? showEnd(r).date
        : key === 'meta_status' ? metaShort(r.meta_status)?.label ?? null
        : key === 'event_time' ? sessionTimes(r)[0] ?? null
        : key === 'event_date' ? (r.event_date ? `${r.event_date} ${sessionTimes(r)[0] ?? '99:99'}` : null)
        : key === 'tickets_sold' ? soldOf(r)
        : key === 'fill' ? fillOf(r)
        : key === 'hall_capacity' ? capacityOf(r)
        : (r[key] as string | number | null)
    out.sort((a, b) => {
      const av = val(a)
      const bv = val(b)
      if (av === bv && key === 'event_time' && a.event_date !== b.event_date) {
        if (!a.event_date) return 1
        if (!b.event_date) return -1
        return a.event_date < b.event_date ? -1 : 1
      }
      if (av === bv) return (a.row_no - b.row_no) * dir
      if (av === null || av === undefined || av === '') return 1
      if (bv === null || bv === undefined || bv === '') return -1
      return (av < bv ? -1 : 1) * dir
    })
    return out
  }, [rows, passes, sort])

  const chkIssue = useMemo(() => {
    let bad = 0, warn = 0
    for (const r of filtered) {
      const cs = checks.get(r.id) ?? []
      if (checkBad(cs).length) bad++
      else if (checkIssues(cs).length) warn++
    }
    return { bad, warn }
  }, [filtered, checks])
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const visible = filtered.slice(page * pageSize, page * pageSize + pageSize)
  // Продажі по подіях з усіх запусків: квитки події — один раз, витрати — усіх її запусків
  const byEvent = useMemo(() => salesByEvent(rows), [rows])
  const sums = useMemo(
    () => ({
      total: filtered.reduce((s, r) => s + (r.total_budget ?? 0), 0),
      spent: filtered.reduce((s, r) => s + (r.spent_usd ?? 0), 0),
      // Квитки: лише продані (без «у реалізації»), кожна подія один раз; витрати — усіх запусків події
      tix: ticketTotals(filtered),
      // Шкала смужки продажів — 90-й перцентиль, щоб один рекордний концерт не робив усі смужки крихітними
      maxTickets: (() => {
        const t = filtered.map(r => soldOf(r) ?? 0).filter(n => n > 0).sort((a, b) => a - b)
        return t.length ? t[Math.floor((t.length - 1) * 0.9)] : 0
      })(),
      active: filtered.filter(r => r.status === 'в показе').length,
      // Витрати проти запланованого бюджету — лише по запусках, де бюджет відомий
      ...filtered.reduce((a, r) => {
        const b = budgetOf(r)
        if (b) { a.budget += b.amount; a.budgetSpent += r.spent_usd ?? 0 }
        return a
      }, { budget: 0, budgetSpent: 0 }),
      pay: paySums(filtered, payCfg),
    }),
    [filtered, payCfg],
  )

  function toggleSort(key: SortKey) {
    setSort(s => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'row_no' ? -1 : 1 }))
  }

  async function quick(r: Launch, patch: LaunchDraft) {
    if (!canEdit) return
    try {
      await update(r.id, patch)
    } catch (e) {
      setToast('Не вдалося зберегти: ' + (e as Error).message)
    }
  }

  async function uploadReport(r: Launch, file: File) {
    await reports.upload(r.id, file)
    if (!r.is_reported) await quick(r, { is_reported: true })
    setToast('Звіт додано')
  }

  async function syncSpend() {
    setSyncing(true)
    try {
      const { data, error } = await supabase.functions.invoke('refresh-spend', { body: {} })
      if (error) {
        let msg = error.message
        try {
          msg = (await (error as { context?: Response }).context?.json())?.error ?? msg
        } catch { /* тіло без JSON */ }
        throw new Error(msg)
      }
      await reload?.()
      setSpendReport(data as SpendReport)
    } catch (e) {
      setToast('Не вдалося оновити витрати: ' + (e as Error).message)
    } finally {
      setSyncing(false)
    }
  }

  async function syncSheets() {
    setSheetSync(true)
    try {
      const { data, error } = await supabase.functions.invoke('sync-sheets', { body: {} })
      if (error) {
        let msg = error.message
        try {
          msg = (await (error as { context?: Response }).context?.json())?.error ?? msg
        } catch { /* тіло без JSON */ }
        throw new Error(msg)
      }
      // нові рядки одразу отримують час події (таблиця teatr.org / сторінка karabas.com)
      await supabase.functions.invoke('event-times', { body: {} }).catch(() => null)
      await reload?.()
      setSyncReport(data as SyncReport)
    } catch (e) {
      setToast('Не вдалося синхронізувати: ' + (e as Error).message)
    } finally {
      setSheetSync(false)
    }
  }

  async function syncSales() {
    setSalesSync(true)
    try {
      const { data, error } = await supabase.functions.invoke('sync-sales', { body: {} })
      if (error) {
        let msg = error.message
        try {
          msg = (await (error as { context?: Response }).context?.json())?.error ?? msg
        } catch { /* тіло без JSON */ }
        throw new Error(msg)
      }
      if (!data?.ok) throw new Error(data?.error ?? 'невідома помилка')
      await reload?.()
      setToast(`Продажі оновлено: прив’язано ${data.linked_count} запусків` +
        (data.moved_count ? `, з них ${data.moved_count} з іншою датою у звіті` : '') +
        (data.unmatched_count ? ` · ${data.unmatched_count} подій звіту без запуску` : ''))
    } catch (e) {
      setToast('Не вдалося оновити продажі: ' + (e as Error).message)
    } finally {
      setSalesSync(false)
    }
  }

  /** Продаж білетів факт: число + підказка з сеансами звіту; позначка, якщо у звіті інша дата події. */
  const ticketsCell = (r: Launch) => {
    if (r.tickets_sold == null) return <span className="muted" title="Події немає у звіті продажів">—</span>
    const t = r.tickets_detail
    const sold = soldOf(r) ?? 0
    const res = reservedOf(r)
    const { perTicket, event } = eventPerTicket(r, byEvent)
    const fill = fillOf(r)
    const tip = [
      `Продано: ${fmtNum(sold)} шт${res ? ` · у реалізації: ${fmtNum(res)} шт · разом у звіті: ${fmtNum(r.tickets_sold)} шт` : ''}`,
      fill != null ? `Продано ${fmtPct(fill)} від ємності залу (${capText(r)})` : null,
      ...(t?.sessions ?? []).map(x => `${x.session}: продано ${fmtNum(x.sold)}, у реалізації ${fmtNum(x.reserved)}, разом ${fmtNum(x.qty)}`),
      t?.sum ? `Сума: ${fmtNum(Math.round(t.sum))} грн` : null,
      t?.by === 'moved' ? `Увага: у звіті продажів дата події ${fmtDate(t.report_date)}` : null,
      r.tickets_synced_at ? `Звіт продажів Karabas на ${fmtDateTime(r.tickets_synced_at)}` : null,
      perTicket ? `Реклама на 1 проданий квиток: ≈ ${fmtMoneyCents(perTicket)}${event && event.launches > 1 ? ` (витрати всіх ${event.launches} запусків події ${fmtMoneyCents(event.spent)} / ${fmtNum(event.sold)} продано)` : ''}` : null,
    ].filter(Boolean).join('\n')
    return (
      <span className="cell-bar tickets" title={tip}>
        <span>
          <span className="t-main">
            {fmtNum(sold)}
            {fill != null && <small className={'t-pct' + (fill >= 1 ? ' full' : '')}>{fmtPct(fill)}</small>}
          </span>
          {res > 0 && <small className="t-res">+{fmtNum(res)}</small>}
          {t?.by === 'moved' && <span className="plan-tag warn">{fmtDate(t.report_date, true)}</span>}
        </span>
        {sums.maxTickets > 0 && <InfoBar ratio={sold / sums.maxTickets} tone="good" label={`${fmtNum(sold)} квитків продано; повна смужка — від ${fmtNum(sums.maxTickets)}`} />}
      </span>
    )
  }

  /** Витрачено: сума + смужка використання бюджету (жовта — перевитрата понад 2%). */
  const spentCell = (r: Launch) => {
    if (r.spent_usd == null) return <span className="muted">—</span>
    const b = budgetOf(r)
    if (!b) return <span title="Бюджет не вказано — частку не порахувати">{fmtMoney(r.spent_usd)}</span>
    const ratio = r.spent_usd / b.amount
    const pct = Math.round(ratio * 100)
    const tip = `Витрачено ${fmtMoney(r.spent_usd)} з ${fmtMoney(b.amount)} (${pct}%)` +
      (b.derived ? `\nБюджет оцінено: ${fmtMoney(r.daily_budget)}/добу × ${b.days} дн показів` : '\nВід загального бюджету') +
      (ratio > 1.02 ? '\nПеревитрата бюджету' : '')
    return (
      <span className="cell-bar" title={tip}>
        <span>{fmtMoney(r.spent_usd)}</span>
        <InfoBar ratio={ratio} tone={ratio > 1.02 ? 'over' : undefined} label={`${pct}% бюджету`} />
      </span>
    )
  }

  const reportBtn = (r: Launch, labelled?: boolean) => (
    <ReportButton
      reports={reports.byLaunch.get(r.id)}
      canEdit={canEdit}
      labelled={labelled}
      onUpload={f => uploadReport(r, f)}
      onError={m => setToast('Помилка: ' + m)}
    />
  )

  const adsLink = (r: Launch, labelled?: boolean) => {
    const url = adsManagerUrl(r)
    if (!url)
      return (
        <span className="rep-btn is-empty am-btn" title="Немає ID групи (ad set)" aria-label="Немає посилання на Ads Manager">
          <Icon name="external" size={15} />
          {labelled && <span>Ads Manager</span>}
        </span>
      )
    return (
      <a
        className="rep-btn am-btn"
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={e => e.stopPropagation()}
        title={`Відкрити в Ads Manager (ad set ${r.adset_id ?? ''})`}
        aria-label="Відкрити в Ads Manager"
      >
        <Icon name="external" size={15} />
        <span>{labelled ? 'Ads Manager' : 'Ads'}</span>
      </a>
    )
  }

  /** Оплата: статус + сума; підказка — рахунок і дати. */
  const payCell = (r: Launch, inTable = false) => {
    const st = payState(r)
    if (st === 'none') return <span className="muted" title="Запуск ще не відбувся (немає позначки «Запуск», показів і витрат) — до оплати не рахується">—</span>
    const a = payAmount(r, payCfg)
    const tip = [
      PAY_LABEL[st],
      st !== 'free' ? `Сума: ${a ? fmtPay(a, payCfg) : 'ставку не задано'}${a && payCfg.currency !== displayCurrency() ? ` = ${fmtPayNative(payAmountNative(r, payCfg), payCfg)} за курсом НБУ` : ''}${r.pay_rate != null ? ' (власна ставка)' : ''}` : null,
      r.pay_invoice ? `Рахунок: ${r.pay_invoice}` : null,
      r.pay_invoiced_at ? `Виставлено: ${fmtDate(r.pay_invoiced_at)}` : null,
      r.pay_paid_at ? `Оплачено: ${fmtDate(r.pay_paid_at)}` : null,
      !r.pay_status ? 'Статус «авто»: запуск відбувся, оплату ще не позначено' : null,
    ].filter(Boolean).join('\n')
    const day = st === 'paid' && r.pay_paid_at ? fmtDate(r.pay_paid_at, true) : st === 'invoiced' && r.pay_invoiced_at ? fmtDate(r.pay_invoiced_at, true) : ''
    const sum = st !== 'free' ? (a ? fmtPay(a, payCfg) : 'без ставки') : ''
    // У таблиці дата переходить у другий рядок до суми — колонка вужча
    if (inTable) return (
      <span className={'pay-st ' + st} title={tip}>
        <span className="pay-pill">{PAY_SHORT[st]}</span>
        {(day || sum) && <small>{[day, sum].filter(Boolean).join(' · ')}</small>}
      </span>
    )
    return (
      <span className={'pay-st ' + st} title={tip}>
        <span className="pay-pill">{PAY_SHORT[st]}{day ? ` ${day}` : ''}</span>
        {sum && <small>{sum}</small>}
      </span>
    )
  }

  const metaCell = (r: Launch) => {
    const m = metaShort(r.meta_status)
    return m ? <span className={'meta-st ' + m.tone} title={r.meta_status ?? ''}>{m.label}</span> : <span className="muted">—</span>
  }
  const endCell = (r: Launch, short = true, bar = false) => {
    const e = showEnd(r)
    const f = bar ? flight(r) : null
    const fb = f && (
      <InfoBar
        ratio={f.done / f.total}
        tone={e.plan ? undefined : 'done'}
        label={e.plan ? `Минуло ${f.done} з ${f.total} дн показів` : `Покази завершено: ${f.total} дн`}
      />
    )
    const ftip = f ? (e.plan ? `\nМинуло ${f.done} з ${f.total} дн показів` : `\nПоказувалось ${f.total} дн`) : ''
    if (e.plan) return e.date
      ? <span className="end-plan" title={'Планове завершення за розкладом групи в Meta' + ftip}>
          <span>{fmtDate(e.date, short)}<span className="plan-tag">план</span></span>
          {fb}
        </span>
      : <span className="muted" title="Група показується, дати завершення в розкладі немає">без дати</span>
    return e.date
      ? <span className={fb ? 'end-plan' : undefined} title={'Останній день з показами' + ftip}><span>{fmtDate(e.date, short)}</span>{fb}</span>
      : <span className="muted">—</span>
  }

  const activeFilters = [scope, chkF, status, type, city, month, startMonth, etime, hasRep, flag, src, payCfg.enabled && payF].filter(Boolean).length + (period !== 'all' ? 1 : 0)

  /** Активні фільтри людською мовою — для шапки експортованих файлів */
  const filterLabels = () => [
    q.trim() && `пошук «${q.trim()}»`,
    ...(scope?.labels ?? []),
    chkF && (chkF === 'bad' ? 'чекліст: лише розбіжності' : 'чекліст: бракує даних або розбіжність'),
    src && `таблиця: ${groupLabel(src)}`,
    status && `статус: ${status === 'в показе' ? 'в показі' : status}`,
    type && `тип РК: ${type}`,
    city && `місто: ${city}`,
    month && `подія: ${monthLabel(month, true).toLowerCase()}`,
    startMonth && `запуск: ${monthLabel(startMonth, true).toLowerCase()}`,
    etime && `час події: ${TIME_PERIODS[etime] ?? etime}`,
    hasRep && (hasRep === 'with' ? 'зі звітом' : 'без звіту'),
    period !== 'all' && (period === 'upcoming' ? 'майбутні події' : 'минулі події'),
    flag && (flag === 'not_launched' ? 'не запущено' : 'запущено, без звіту'),
    payCfg.enabled && payF && `оплата: ${payF === 'due' ? 'до оплати' : PAY_LABEL[payF]}`,
  ].filter(Boolean) as string[]

  async function exportAs(fmt: ExportFormat) {
    const file = `zapusky-karabas-${year || 'vsi-roky'}-${today}.${fmt}`
    if (fmt === 'csv') {
      download(file, toCsv(filtered, payCfg.enabled ? payCfg : undefined))
      logActivity('export.csv', null, { file, rows: filtered.length })
      return
    }
    setExporting(fmt)
    try {
      const ex = await import('../lib/exporters')
      const meta = { scope: yearTitle, filters: filterLabels(), lastSpend: lastSync, lastSales, payments: payCfg.enabled ? payCfg : undefined }
      if (fmt === 'xlsx') await ex.exportXlsx(filtered, meta, file)
      else await ex.exportPdf(filtered, meta, file)
      logActivity(fmt === 'xlsx' ? 'export.xlsx' : 'export.pdf', null, { file, rows: filtered.length })
    } catch (e) {
      setToast('Не вдалося сформувати файл: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setExporting(null)
    }
  }
  const resetFilters = () => {
    setScope(null); setChkF(''); setStatus(''); setType(''); setCity(''); setMonth(''); setStartMonth(''); setEtime(''); setHasRep(''); setPeriod('all'); setFlag(''); setSrc(''); setPayF(''); setQ('')
  }

  const Th = ({ k, children, className, tip }: { k: SortKey; children: React.ReactNode; className?: string; tip?: string }) => (
    <th className={className} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="th-btn" onClick={() => toggleSort(k)} title={tip ? `${tip}\nНатисніть, щоб відсортувати` : 'Натисніть, щоб відсортувати'}>
        {children}
        <span className="sort-ind">{sort.key === k ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
      </button>
    </th>
  )

  return (
    <div className="page launches">
      <div className="page-head">
        <div>
          <h1>Запуски</h1>
          <p className="muted">{loading ? 'Завантаження…' : `${yearTitle} · ${fmtNum(filtered.length)} з ${fmtNum(rows.length)} записів`}
            {!loading && lastSync && <span className="hide-sm"> · витрати з Meta: {fmtDateTime(lastSync)}</span>}</p>
        </div>
        <div className="head-actions">
          <ExportMenu count={filtered.length} busy={exporting} onPick={exportAs} filters={filterLabels()} />
          {payCfg.enabled && (
            <button className="btn" onClick={() => setShowPay(true)} aria-label="Оплата за запуски" title="Оплата за запуски: виставити рахунок, позначити оплату (за поточними фільтрами)">
              <Icon name="wallet" /><span>Оплати</span>
            </button>
          )}
          {canSync && (
            <button
              className={'btn' + (sheetSync ? ' is-busy' : '')}
              disabled={sheetSync}
              onClick={syncSheets}
              aria-label="Синхронізувати з робочими таблицями"
              title={`Підтягнути нові рядки з робочих Google-таблиць${sheets.filter(x => x.active).length ? ' ' + sheets.filter(x => x.active).map(x => `«${x.label}»`).join(', ') : ''} та доповнити порожні поля наявних запусків.\nПравки, зроблені в застосунку, не перезаписуються. Автоматично — щодня о 9:00. Список таблиць — у «Налаштуваннях».`}
            >
              <Icon name="table" className={sheetSync ? 'pulse' : undefined} /><span className="hide-sm">{sheetSync ? 'Синхронізую…' : 'Синхронізувати з таблицями'}</span><span className="show-sm">Таблиці</span>
            </button>
          )}
          {canSync && (
            <button
              className={'btn' + (salesSync ? ' is-busy' : '')}
              disabled={salesSync}
              onClick={syncSales}
              aria-label="Оновити продажі квитків"
              title={'Підтягнути фактичний продаж квитків (стовпчик «Разом, шт») з усіх підключених звітів продажів Karabas і прив’язати до запусків за подією, датою й містом. Автоматично — щодня о 9:00' + (lastSales ? `\nОстаннє оновлення: ${fmtDateTime(lastSales)}` : '')}
            >
              <Icon name="ticket" className={salesSync ? 'pulse' : undefined} /><span className="hide-sm">{salesSync ? 'Оновлюю продажі…' : 'Оновити продажі'}</span><span className="show-sm">Продажі</span>
            </button>
          )}
          {canSync && (
            <button
              className={'btn' + (syncing ? ' is-busy' : '')}
              disabled={syncing}
              onClick={syncSpend}
              aria-label="Оновити витрати з Meta Ads"
              title={'Підтягнути з Meta Ads фактичні витрати, статус групи оголошень і дати першого/останнього показу — для майбутніх подій і тих, що минули за останні 14 днів. Автоматично — щодня о 9:00' + (lastSync ? `\nОстаннє оновлення: ${fmtDateTime(lastSync)}` : '')}
            >
              <Icon name="refresh" className={syncing ? 'spin' : undefined} /><span className="hide-sm">{syncing ? 'Оновлюю…' : 'Оновити витрати'}</span><span className="show-sm">Витрати</span>
            </button>
          )}
          {canEdit && (
            <button className="btn primary" onClick={() => { setNewSeed(null); setEditing('new') }}>
              <Icon name="plus" />Новий запуск
            </button>
          )}
        </div>
      </div>

      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input type="search" placeholder="Пошук через кому: посилання, місто, дата 13.12…" title="Кілька умов через кому — показуються запуски, що підходять під усі. Напр.: kyiv.karabas.com/назва-події, Київ, 13.12 (дата події: 13.12, 13.12.2026, 12.2026)" value={q} onChange={e => setQ(e.target.value)} />
        </label>
        {years.length > 1 && (
          <select className="year-select" value={year} onChange={e => setYearSel(e.target.value)} aria-label="Рік запуску" title="Рік запуску (за датою старту РК)">
            {years.map(y => <option key={y} value={String(y)}>{y}</option>)}
            <option value="">Усі роки</option>
          </select>
        )}
        <div className="seg" role="group" aria-label="Період">
          {(['all', 'upcoming', 'past'] as Period[]).map(p => (
            <button key={p} className={period === p ? 'on' : ''} onClick={() => setPeriod(p)}>
              {p === 'all' ? 'Усі' : p === 'upcoming' ? 'Майбутні' : 'Минулі'}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Вигляд">
          <button className={view === 'table' ? 'on' : ''} aria-pressed={view === 'table'} onClick={() => setView('table')}>Таблиця</button>
          <button className={view === 'check' ? 'on' : ''} aria-pressed={view === 'check'} onClick={() => setView('check')}
            title="Чекліст: дата, час, місто, зал, URL, бюджет і статус Meta по кожному запуску; розбіжності — червоним">Чекліст</button>
        </div>
        <button className={'btn filters-toggle' + (activeFilters ? ' has' : '')} onClick={() => setShowFilters(v => !v)}>
          <Icon name="filter" />Фільтри{activeFilters ? ` · ${activeFilters}` : ''}
        </button>
      </div>

      <div className={'filters' + (showFilters ? ' open' : '')}>
        {srcGroups.length > 1 && (
          <select value={src} onChange={e => setSrc(e.target.value)} aria-label="Таблиця">
            <option value="">Усі таблиці</option>
            {srcGroups.map(([g, n]) => <option key={g} value={g}>{groupLabel(g)} · {n}</option>)}
          </select>
        )}
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Статус">
          <option value="">Усі статуси</option>
          <option value="в показе">В показі</option>
          <option value="стоп">Стоп</option>
        </select>
        <select value={type} onChange={e => setType(e.target.value)} aria-label="Тип РК">
          <option value="">Усі типи РК</option>
          {typeOptions.map(([t, n]) => <option key={t} value={t}>{t} · {n}</option>)}
        </select>
        <select value={city} onChange={e => setCity(e.target.value)} aria-label="Місто">
          <option value="">Усі міста</option>
          {cityOptions.map(([t, n]) => <option key={t} value={t}>{t} · {n}</option>)}
        </select>
        <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Місяць події">
          <option value="">Усі місяці події</option>
          {months.map(([m, n]) => <option key={m} value={m}>Подія: {monthLabel(m, true).toLowerCase()} · {n}</option>)}
        </select>
        <select className="sort-sm" value={`${sort.key}:${sort.dir}`} onChange={e => { const [k, d] = e.target.value.split(':'); setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 }) }} aria-label="Сортування">
          {!SORT_SM.some(o => o[0] === `${sort.key}:${sort.dir}`) && <option value={`${sort.key}:${sort.dir}`}>Сортування: з таблиці</option>}
          {SORT_SM.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
        <select value={startMonth} onChange={e => setStartMonth(e.target.value)} aria-label="Місяць запуску">
          <option value="">Усі місяці запуску</option>
          {startMonths.map(([m, n]) => <option key={m} value={m}>Запуск: {monthLabel(m, true).toLowerCase()} · {n}</option>)}
        </select>
        <select value={etime} onChange={e => setEtime(e.target.value)} aria-label="Час події" title="Час початку події; для кількох сеансів у день достатньо збігу одного">
          <option value="">Будь-який час</option>
          <optgroup label="Період">
            {Object.entries(TIME_PERIODS).map(([k, v]) => <option key={k} value={k}>{v[0].toUpperCase() + v.slice(1)}</option>)}
          </optgroup>
          {timeOptions.length > 0 && (
            <optgroup label="Точний час">
              {timeOptions.map(([t, n]) => <option key={t} value={t}>{t} · {n}</option>)}
            </optgroup>
          )}
        </select>
        <select value={hasRep} onChange={e => setHasRep(e.target.value as typeof hasRep)} aria-label="Звіт">
          <option value="">Зі звітом і без</option>
          <option value="with">Є звіт (скріншот)</option>
          <option value="without">Немає звіту</option>
        </select>
        {payCfg.enabled && (
          <select value={payF} onChange={e => setPayF(e.target.value as typeof payF)} aria-label="Оплата">
            <option value="">Оплата: усі</option>
            <option value="due">До оплати (не оплачено + рахунок)</option>
            <option value="unpaid">Не оплачено</option>
            <option value="invoiced">Рахунок виставлено</option>
            <option value="paid">Оплачено</option>
            <option value="free">Без оплати</option>
            <option value="none">Ще не запущено</option>
          </select>
        )}
        {flag && (
          <button className="chip" onClick={() => setFlag('')} aria-label="Скинути відмітку">
            {flag === 'not_launched' ? 'Не запущено' : 'Запущено, без звіту'}<Icon name="close" size={14} />
          </button>
        )}
        {(activeFilters > 0 || q) && <button className="btn ghost small" onClick={resetFilters}>Скинути все</button>}
      </div>

      {/* Активні фільтри видно завжди (навіть коли панель фільтрів згорнута) — щоб не експортувати зайві рядки */}
      {(activeFilters > 0 || q.trim() || fromDash) && (
        <div className={'active-filters' + (fromDash ? ' from-dash' : '')} role="status">
          <Icon name="filter" size={15} />
          <span>
            {fromDash && <b>З дашборда · </b>}
            {filterLabels().length ? <>Фільтри: {filterLabels().join(' · ')}</> : 'Без фільтрів'}
            <span className="muted"> — показано {fmtNum(filtered.length)} з {fmtNum(rows.length)} запусків</span>
            {fromDash && fromDash.count !== filtered.length && (
              <span className="muted"> (на дашборді було {fmtNum(fromDash.count)}{fromDash.year !== year ? `; тут обрано ${year || 'усі роки'}, а на дашборді — ${fromDash.year || 'усі роки'}` : ''})</span>
            )}
          </span>
          {(activeFilters > 0 || q.trim()) && <button className="btn ghost small" onClick={() => { resetFilters(); setFromDash(null) }}>Скинути</button>}
          {fromDash && !(activeFilters > 0 || q.trim()) && <button className="btn ghost small" onClick={() => setFromDash(null)} aria-label="Закрити">Закрити</button>}
        </div>
      )}

      <div className="stat-tiles" aria-label="Підсумки за відфільтрованими запусками">
        <button type="button" className={'stat-tile compact st-click' + (chkIssue.bad ? ' st-bad' : '')} aria-pressed={chkF === 'bad'}
          onClick={() => { setView('check'); setChkF(chkF === 'bad' ? '' : 'bad') }}
          title={`Автоматичний чекліст за відфільтрованими запусками:\nз розбіжностями (червоне) — ${fmtNum(chkIssue.bad)}\nбракує даних (жовте) — ${fmtNum(chkIssue.warn)}\nНатисніть, щоб показати лише запуски з розбіжностями`}>
          <span className="st-label">Розбіжності</span>
          <b className="st-value">{fmtNum(chkIssue.bad)}</b>
          <span className="st-note">{chkIssue.warn ? `ще ${fmtNum(chkIssue.warn)} без частини даних` : 'чекліст'}</span>
        </button>
        <div className="stat-tile compact" title="Скільки подій зараз у показі (статус «в показі») серед відфільтрованих">
          <span className="st-label">У показі</span>
          <b className="st-value">{fmtNum(sums.active)}</b>
        </div>
        <div className="stat-tile" title={`Фактичні витрати з Meta.\nСмужка — запуски з відомим бюджетом: витрачено ${fmtMoney(Math.round(sums.budgetSpent))} з ${fmtMoney(Math.round(sums.budget))} (загальний бюджет або добовий × дні показів).\nСума загальних бюджетів: ${fmtMoney(sums.total)}`}>
          <span className="st-label">Витрачено</span>
          <b className="st-value">{fmtMoney(Math.round(sums.spent))}</b>
          <InfoBar ratio={sums.budget ? sums.budgetSpent / sums.budget : 0} tone={sums.budget && sums.budgetSpent > sums.budget * 1.02 ? 'over' : undefined} label="Частка використаного бюджету" />
          <span className="st-note">{sums.budget ? `${Math.round((sums.budgetSpent / sums.budget) * 100)}% запланованого бюджету` : 'бюджети не вказані'}</span>
        </div>
        <div className="stat-tile" title={[
          `Фактично продано ${fmtNum(sums.tix.sold)} квитків по ${fmtNum(sums.tix.events)} подіях.`,
          sums.tix.reserved ? `Ще у реалізації (не продані, у підсумок і вартість квитка не входять): ${fmtNum(sums.tix.reserved)}; разом у звітах: ${fmtNum(sums.tix.total)}.` : null,
          'Квитки події рахуються один раз, навіть якщо на неї кілька запусків; реклама на квиток — витрати всіх запусків подій з продажами / продані квитки.',
          'Це не ціна покупки, атрибутованої Meta: у знаменнику всі продані квитки події з будь-якого каналу.',
          lastSales ? `Звіт продажів Karabas на ${fmtDateTime(lastSales)}` : 'Продажі ще не підтягнуті — натисніть «Оновити продажі»',
        ].filter(Boolean).join('\n')}>
          <span className="st-label">Квитків продано</span>
          <b className="st-value">{fmtNum(sums.tix.sold)}</b>
          <InfoBar ratio={filtered.length ? sums.tix.launches / filtered.length : 0} tone="good" label={`Дані продажів є для ${sums.tix.launches} з ${filtered.length} запусків`} />
          <span className="st-note">
            {sums.tix.perTicket ? `≈ ${fmtMoneyCents(sums.tix.perTicket)} реклами на проданий квиток` : `продажі по ${fmtNum(sums.tix.launches)} з ${fmtNum(filtered.length)}`}
          </span>
        </div>
        {payCfg.enabled && (() => {
          const p = sums.pay
          const dueSum = p.unpaid.sum + p.invoiced.sum
          const billed = dueSum + p.paid.sum
          return (
            <button type="button" className="stat-tile st-click" onClick={() => setShowPay(true)} title={[
              `Не оплачено (без рахунку): ${fmtNum(p.unpaid.n)} запусків · ${fmtPay(p.unpaid.sum, payCfg)}`,
              `Рахунок виставлено, чекає оплати: ${fmtNum(p.invoiced.n)} · ${fmtPay(p.invoiced.sum, payCfg)}`,
              `Оплачено: ${fmtNum(p.paid.n)} · ${fmtPay(p.paid.sum, payCfg)}`,
              p.noRate ? `Без ставки (рахуються як 0): ${fmtNum(p.noRate)}` : null,
              'Натисніть, щоб виставити рахунок або позначити оплату',
            ].filter(Boolean).join('\n')}>
              <span className="st-label">До оплати</span>
              <b className="st-value">{fmtPay(dueSum, payCfg)}</b>
              <InfoBar ratio={billed ? p.paid.sum / billed : 0} tone="good" label={`Оплачено ${fmtPay(p.paid.sum, payCfg)} з ${fmtPay(billed, payCfg)}`} />
              <span className="st-note">{fmtNum(p.unpaid.n)} без рахунку · {fmtNum(p.invoiced.n)} у рахунках{p.invoiced.sum ? ` (${fmtPay(p.invoiced.sum, payCfg)})` : ''}</span>
            </button>
          )
        })()}
      </div>
      <div className="bar-legend" aria-hidden="true">
        <span><i className="sw" /> бюджет використано / період показів минув</span>
        <span><i className="sw over" /> перевитрата бюджету</span>
        <span><i className="sw good" /> продаж квитків (повна — серед топ-10%)</span>
        <span><i className="sw done" /> покази завершено</span>
        <span className="muted">Наведіть на значення чи заголовок колонки — з’явиться пояснення</span>
      </div>

      {view === 'check' && <ChecklistView rows={visible} checks={checks} loading={loading} chkF={chkF} setChkF={setChkF} onOpen={openRow} />}

      {/* Десктоп: таблиця */}
      {view === 'table' && <>
      <div className="table-wrap card">
        <table className="grid-table">
          <thead>
            <tr>
              <Th k="row_no" className="c-no" tip="Номер запуску в робочій таблиці. Номер у рамці зі стрілкою — кнопка: відкриває картку події">№</Th>
              <Th k="campaign_type" tip="Тип рекламної кампанії: чий бюджет і формат">Тип РК</Th>
              <Th k="start_date" tip="Дата старту рекламної кампанії за планом">Старт</Th>
              <th className="th-pair" aria-sort={sort.key === 'event_date' || sort.key === 'event_time' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button className="th-btn" onClick={() => toggleSort('event_date')} title={'Дата події; позначка — скільки днів лишилось\nНатисніть, щоб відсортувати за датою й часом'}>
                  Дата події<span className="sort-ind">{sort.key === 'event_date' ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
                </button>
                <button className="th-btn th-sub" onClick={() => toggleSort('event_time')} title={'Сортувати лише за часом початку (ранні → пізні); однаковий час — за датою'}>
                  час<span className="sort-ind">{sort.key === 'event_time' ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
                </button>
              </th>
              <Th k="event_name" className="th-event">Назва події</Th>
              <Th k="city">Місто</Th>
              <Th k="status" tip="Робочий статус запуску в таблиці: в показі чи стоп">Статус</Th>
              <Th k="meta_status" className="c-meta" tip="Стан групи оголошень у кабінеті Meta (навчання, активна, вимкнена…)">Meta</Th>
              <Th k="first_impression_date" className="th-wrap" tip="Перший день, коли реклама реально показувалась">Перший показ</Th>
              <Th k="show_end" className="th-wrap" tip={"Останній день показів; для активних груп — планове завершення з Meta («план»).\nСмужка — скільки минуло з періоду показів"}>Кінець показів</Th>
              <Th k="daily_budget" className="num th-wrap" tip={`Добовий бюджет групи, ${curLabel()}`}>{'Добо\u00ADвий'}</Th>
              <Th k="total_budget" className="num th-wrap" tip={`Загальний бюджет на весь період, ${curLabel()}`}>{'Загаль\u00ADний'}</Th>
              <Th k="spent_usd" className="num th-wrap" tip={`Фактичні витрати з Meta, ${curLabel()}.\nСмужка — частка використаного бюджету (загального або добовий × дні показів); жовта — перевитрата`}>Витрати META</Th>
              <Th k="tickets_sold" className="num th-wrap" tip={"Продано квитків на подію за звітами Karabas — лише фактично продані.\n«+N» — ще у реалізації (не продані), у вартість квитка не входять.\n«N%» — продано від ємності залу.\nСмужка — порівняно з топ-10% продажів серед показаних рядків (повна смужка)"}>Квитків продано</Th>
              <Th k="hall_capacity" className="num th-wrap" tip={"Ємність залу — місць на всі покази: місткість залу з бази Karabas × кількість показів.\nПокази — різні дата й час у звіті продажів, а без звіту — час події («15:00, 18:00»)"}>{'Ємність залу'}</Th>
              {/* М’які переноси (\u00AD): слово ділиться лише тоді, коли таблиці бракує ширини */}
              <th className="c-check">{'За\u00ADпуск'}</th>
              <th className="c-check">Звіт</th>
              <th className="c-rep" title="Посилання на групу оголошень в Ads Manager">{'Кабі\u00ADнет'}</th>
              <th className="c-rep">{'Ска\u00ADчати'}</th>
              {payCfg.enabled && <th className="c-pay" title={`Оплата за запуск: статус і сума, ${curLabel()}`}>Оплата</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map(r => {
              const d = daysUntil(r.event_date)
              return (
                <tr key={r.id} onClick={e => openRow(r, e.currentTarget)} onKeyDown={rowKey(r)} tabIndex={0} aria-haspopup="dialog" className={rowCls(r)}>
                  <td className="c-no">
                    {hasCard(r) ? <CardLink id={r.id} no={launchNo(r)} /> : <span className="no-num">{launchNo(r)}</span>}
                  </td>
                  <td><span className="type-tag" title={r.campaign_type ?? ''}>{r.campaign_type ?? '—'}</span></td>
                  <td className="nowrap">{fmtDate(r.start_date, true)}</td>
                  <td className="c-edate">
                    <span className="nowrap">{fmtDate(r.event_date)}</span>
                    {(r.event_time || (d !== null && d >= 0 && d <= 30)) && (
                      <span className="edate-sub">
                        {r.event_time && <span className="etime" title={`Час події ${eventTimeSource(r.event_time_source)}`}>{r.event_time}</span>}
                        {d !== null && d >= 0 && d <= 30 && <span className={'dleft' + (d <= 3 ? ' soon' : '')}>{d === 0 ? 'сьогодні' : `${d} дн`}</span>}
                      </span>
                    )}
                  </td>
                  <td className="c-event">
                    <span className="ev-in">
                      <span className="clamp" title={r.event_name ?? ''}>{r.event_name}</span>
                      {r.event_url && (
                        <a href={r.event_url} target="_blank" rel="noreferrer" className="ext" onClick={e => e.stopPropagation()} title="Відкрити сторінку події" aria-label="Відкрити сторінку події">
                          <Icon name="external" size={14} />
                        </a>
                      )}
                    </span>
                  </td>
                  <td className="c-city"><span className="city-in" title={r.city ?? ''}>{r.city}</span></td>
                  <td onClick={e => e.stopPropagation()}>
                    <StatusPill status={r.status} disabled={!canEdit} onClick={() => quick(r, { status: r.status === 'в показе' ? 'стоп' : 'в показе' })} />
                  </td>
                  <td className="c-meta">{metaCell(r)}</td>
                  <td className="nowrap">{fmtDate(r.first_impression_date, true)}</td>
                  <td className="c-end">{endCell(r, true, true)}</td>
                  <td className="num">{r.daily_budget != null ? fmtMoney(r.daily_budget) : r.budget_note ? <span className="muted" title={r.budget_note}>…</span> : '—'}</td>
                  <td className="num">{fmtMoney(r.total_budget)}</td>
                  <td className="num">{spentCell(r)}</td>
                  <td className="num">{ticketsCell(r)}</td>
                  <td className="num">{r.hall_capacity ? <span title={capText(r)}>{fmtNum(capacityOf(r))}{showsOf(r) > 1 && <small className="cap-x">{showsOf(r)} × {fmtNum(r.hall_capacity)}</small>}</span> : <span className="muted" title={r.venue ? `Ємність залу «${r.venue}» невідома` : 'Місце проведення не вказано'}>—</span>}</td>
                  <td className="c-check" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" checked={r.is_launched} disabled={!canEdit} onChange={e => quick(r, { is_launched: e.target.checked })} aria-label="Запуск" />
                  </td>
                  <td className="c-check" onClick={e => e.stopPropagation()}>
                    {needsReport(r)
                      ? <input type="checkbox" checked={r.is_reported} disabled={!canEdit} onChange={e => quick(r, { is_reported: e.target.checked })} aria-label="Звіт" />
                      : <span className="muted" title="Для таблиці teatr.org звіт не потрібен">—</span>}
                  </td>
                  <td className="c-rep">{adsLink(r)}</td>
                  <td className="c-rep">{reportBtn(r)}</td>
                  {payCfg.enabled && <td className="c-pay">{payCell(r, true)}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
        {!loading && visible.length === 0 && <div className="empty-table">Нічого не знайдено за цими фільтрами.</div>}
      </div>

      {/* Мобільний: картки */}
      <ul className="cards">
        {visible.map(r => {
          const d = daysUntil(r.event_date)
          return (
            <li key={r.id} className={'lcard card ' + rowCls(r)} onClick={e => openRow(r, e.currentTarget)} onKeyDown={rowKey(r)} tabIndex={0} aria-haspopup="dialog">
              <div className="lcard-top">
                <span className="muted small lcard-no">
                  {hasCard(r) ? <CardLink id={r.id} no={launchNo(r)} prefix="№" /> : <span>№{launchNo(r)}</span>}
                  <span>· {r.campaign_type}</span>
                </span>
                <span onClick={e => e.stopPropagation()}>
                  <StatusPill status={r.status} disabled={!canEdit} onClick={() => quick(r, { status: r.status === 'в показе' ? 'стоп' : 'в показе' })} />
                </span>
              </div>
              <b className="lcard-title">{r.event_name}</b>
              <div className="lcard-meta">
                <span>{r.city}</span>
                <span>{fmtDate(r.event_date)}{r.event_time ? `, ${r.event_time}` : ''}{d !== null && d >= 0 && d <= 30 ? ` · ${d === 0 ? 'сьогодні' : d + ' дн'}` : ''}</span>
              </div>
              {(r.meta_status || r.first_impression_date) && (
                <div className="lcard-meta lcard-shows">
                  {metaCell(r)}
                  {r.first_impression_date && <span>покази {fmtDate(r.first_impression_date, true)} → {endCell(r)}</span>}
                </div>
              )}
              <div className="lcard-bottom">
                <span className="money">
                  {r.daily_budget != null && <>{fmtMoney(r.daily_budget)}<small>/д</small></>}
                  {r.total_budget != null && <> {fmtMoney(r.total_budget)}<small> заг.</small></>}
                  {r.spent_usd != null && <> · {fmtMoney(r.spent_usd)}<small> витр.</small></>}
                  {r.tickets_sold != null && <> · {fmtNum(soldOf(r))}<small> квит.</small></>}
                  {r.hall_capacity ? <> · {fillOf(r) != null && <>{fmtPct(fillOf(r)!)} </>}<small>з {fmtNum(capacityOf(r))} місць{showsOf(r) > 1 ? ` (${showsOf(r)} покази)` : ''}</small></> : null}
                </span>
                <span className="checks" onClick={e => e.stopPropagation()}>
                  <label><input type="checkbox" checked={r.is_launched} disabled={!canEdit} onChange={e => quick(r, { is_launched: e.target.checked })} />Запуск</label>
                  {needsReport(r) && <label><input type="checkbox" checked={r.is_reported} disabled={!canEdit} onChange={e => quick(r, { is_reported: e.target.checked })} />Звіт</label>}
                </span>
              </div>
              {r.spent_usd != null && budgetOf(r) && (
                <div className="lcard-bar" title="Частка використаного бюджету">
                  <InfoBar ratio={r.spent_usd / budgetOf(r)!.amount} tone={r.spent_usd > budgetOf(r)!.amount * 1.02 ? 'over' : undefined} label="Використано бюджету" />
                  <small>{Math.round((r.spent_usd / budgetOf(r)!.amount) * 100)}% бюджету</small>
                </div>
              )}
              {payCfg.enabled && payState(r) !== 'none' && <div className="lcard-pay">{payCell(r)}</div>}
              <div className="lcard-rep">{adsLink(r, true)}{reportBtn(r, true)}</div>
            </li>
          )
        })}
        {!loading && visible.length === 0 && <li className="empty-table">Нічого не знайдено за цими фільтрами.</li>}
      </ul>
      </>}

      <div className="pager">
        <button className="btn icon-only" disabled={page === 0} onClick={() => setPage(p => p - 1)} aria-label="Попередня сторінка"><Icon name="arrowLeft" /></button>
        <span>Сторінка <b>{page + 1}</b> з {pages}</span>
        <button className="btn icon-only" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)} aria-label="Наступна сторінка"><Icon name="arrowRight" /></button>
        <select value={pageSize} onChange={e => setPageSize(Number(e.target.value))} aria-label="Рядків на сторінці">
          {PAGE_SIZES.map(n => <option key={n} value={n}>{n} / стор.</option>)}
        </select>
      </div>

      {canEdit && (
        <button className="fab" onClick={() => { setNewSeed(null); setEditing('new') }} aria-label="Новий запуск"><Icon name="plus" size={24} /></button>
      )}

      {editing && (
        <LaunchEditor
          launch={editing === 'new' ? null : editing}
          seed={editing === 'new' ? newSeed : null}
          canEdit={canEdit}
          reports={editing === 'new' ? undefined : reports.byLaunch.get(editing.id)}
          onUploadReport={editing === 'new' ? undefined : f => uploadReport(editing, f)}
          onRemoveReport={reports.removeReport}
          suggestions={{ types, cities, events }}
          onClose={() => setEditing(null)}
          onSave={async draft => {
            if (editing === 'new') {
              const created = await create(draft)
              setToast(`Запуск №${launchNo(created)} створено`)
            } else {
              await update(editing.id, draft)
              setToast('Зміни збережено')
            }
            setEditing(null)
          }}
          onDelete={editing === 'new' ? undefined : async () => {
            await remove(editing.id)
            setToast('Запис видалено')
            setEditing(null)
          }}
          onDuplicate={editing === 'new' ? undefined : () => {
            const { id: _i, row_no: _r, year: _y, created_at: _c, updated_at: _u, adset_id: _a, ads_manager_url: _am, spent_usd: _s, spent_synced_at: _ss, first_impression_date: _f, last_impression_date: _l, adset_end: _ae, tickets_sold: _ts, tickets_detail: _td, tickets_synced_at: _tsa, event_time: _et, event_time_source: _ets, meta_status: _m, meta_comment: _mc, meta_ad_link: _ml, native: _n, ...rest } = nativeLaunch(editing)
            setNewSeed({ ...rest, is_launched: false, is_reported: false, status: 'в показе', task_date: todayISO(), source: 'app', pay_status: null, pay_invoice: null, pay_invoiced_at: null, pay_paid_at: null })
            setEditing('new')
          }}
        />
      )}

      {spendReport && (
        <SpendReportDialog
          report={spendReport}
          onClose={() => setSpendReport(null)}
          onOpen={id => {
            const r = rows.find(x => x.id === id)
            if (!r) return
            setSpendReport(null)
            setEditing(r)
          }}
        />
      )}
      {syncReport && (
        <SyncReportDialog
          report={syncReport}
          onClose={() => setSyncReport(null)}
          onOpen={l => {
            const r = rows.find(x => (l.id !== undefined && x.id === l.id) || (x.source === l.source && x.row_no === l.row_no))
            if (!r) return
            setSyncReport(null)
            setEditing(r)
          }}
        />
      )}
      {showPay && (
        <PaymentsDialog
          rows={filtered}
          cfg={payCfg}
          canEdit={canEdit}
          scope={filterLabels().length ? `За фільтрами: ${filterLabels().join(' · ')} · ${fmtNum(filtered.length)} запусків` : `${year ? `Усі запуски ${year}` : 'Усі запуски за всі роки'} · ${fmtNum(filtered.length)}`}
          onClose={() => setShowPay(false)}
          onOpen={id => {
            const r = rows.find(x => x.id === id)
            if (!r) return
            setShowPay(false)
            setEditing(r)
          }}
          updateMany={updateMany}
        />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}

function StatusPill({ status, onClick, disabled }: { status: string; onClick: () => void; disabled?: boolean }) {
  const on = status === 'в показе'
  return (
    <button className={'pill ' + (on ? 'pill-on' : 'pill-off')} onClick={onClick} disabled={disabled} title={disabled ? status : `${status} — натисніть, щоб змінити статус`}>
      <Icon name={on ? 'play' : status === 'стоп' ? 'pause' : 'calendar'} size={11} />
      {on ? 'в показі' : !status || status === 'стоп' ? 'стоп' : /план/i.test(status) ? 'план' : status}
    </button>
  )
}

type Facet = 'type' | 'city' | 'month' | 'startMonth' | 'etime'

function uniq(arr: (string | null)[]) {
  return [...new Set(arr.filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'uk'))
}

/** Номер запуску як кнопка переходу в картку події («1769 ›»); клік не відкриває редактор рядка */
function CardLink({ id, no, prefix = '' }: { id: number; no: string | number; prefix?: string }) {
  return (
    <a className="card-link" href={cardHref(id)} onClick={e => e.stopPropagation()} aria-label={`Відкрити картку події, запуск №${no}`} title="Відкрити картку події">
      {prefix}{no}<Icon name="arrowRight" size={14} />
    </a>
  )
}

const CHK_ICON: Record<Check['state'], string> = { ok: '✓', warn: '!', bad: '✕', na: '–' }

/** Автоматичний чекліст: рядок — запуск, колонки — перевірки; червоне — розбіжність, жовте — бракує даних. */
function ChecklistView({ rows, checks, loading, chkF, setChkF, onOpen }: {
  rows: Launch[]; checks: Map<number, Check[]>; loading: boolean
  chkF: '' | 'issues' | 'bad'; setChkF: (v: '' | 'issues' | 'bad') => void
  onOpen: (r: Launch, el: HTMLElement) => void
}) {
  return (
    <section className="card chk-card">
      <div className="card-head">
        <h3>Чекліст запусків</h3>
        <div className="seg" role="group" aria-label="Які запуски показати">
          <button className={chkF === '' ? 'on' : ''} onClick={() => setChkF('')}>Усі</button>
          <button className={chkF === 'issues' ? 'on' : ''} onClick={() => setChkF('issues')}>Є що перевірити</button>
          <button className={chkF === 'bad' ? 'on' : ''} onClick={() => setChkF('bad')}>Лише розбіжності</button>
        </div>
        <span className="muted small chk-legend"><i className="chk-dot ok" /> гаразд <i className="chk-dot warn" /> бракує даних <i className="chk-dot bad" /> розбіжність · рядок відкриває картку</span>
      </div>
      <div className="chk-scroll">
        <table className="chk-table">
          <thead>
            <tr>
              <th className="chk-ev">Запуск</th>
              {CHECK_COLS.map(c => <th key={c.key} title={c.tip}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const cs = checks.get(r.id) ?? []
              const bad = checkBad(cs).length
              return (
                <tr key={r.id} className={bad ? 'has-bad' : ''} tabIndex={0} onClick={e => onOpen(r, e.currentTarget)}
                  onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(r, e.currentTarget) } }}>
                  <td className="chk-ev">
                    <b>№{launchNo(r)}</b> <span className="chk-name">{r.event_name || 'без назви'}</span>
                    <span className="muted small">{[r.campaign_type, r.status === 'в показе' ? 'в показі' : r.status].filter(Boolean).join(' · ')}</span>
                  </td>
                  {CHECK_COLS.map(c => {
                    const k = cs.find(x => x.key === c.key)
                    const st = k?.state ?? 'na'
                    return (
                      <td key={c.key} className={'chk ' + st} title={`${c.label}: ${k?.text ?? ''}`}>
                        <span className="chk-ic" aria-label={st === 'ok' ? 'гаразд' : st === 'bad' ? 'розбіжність' : st === 'warn' ? 'бракує даних' : 'не стосується'}>{CHK_ICON[st]}</span>
                        <span className="chk-tx">{k?.text}</span>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
        {!loading && rows.length === 0 && <div className="empty-table">{chkF ? 'Розбіжностей немає — усе заповнено.' : 'Нічого не знайдено за цими фільтрами.'}</div>}
      </div>
    </section>
  )
}
