import { useEffect, useMemo, useState } from 'react'
import Sparkline from '../components/Sparkline'
import type { Launch } from '../types'
import { BarList, StackedColumnChart, type Datum, type StackDatum } from '../components/Charts'
import { curLabel, withSymbol } from '../lib/money'
import { daysUntil, eventTimeSource, fmtDate, fmtDateTime, fmtNum, fmtMoney, launchNo, monthKey, needsReport, monthLabel, todayISO } from '../lib/format'
import type { LaunchesIntent } from './Launches'
import { Icon } from '../components/Icon'
import { BUDGET_CATEGORIES, budgetCategory } from '../lib/budget'
import { useAccountSpend } from '../lib/accountSpend'
import { useMyAccess } from '../lib/myAccess'
import { groupLabel, launchYear, sourceGroup, sourceGroups, useSheets } from '../lib/sheets'
import MultiPick, { type PickOption } from '../components/MultiPick'
import { loadGeoPack, type GeoPack } from '../lib/geo/pack'
import { isEU } from '../lib/brand'
import { eventName } from '../lib/salesMap'

function group(rows: Launch[], key: (l: Launch) => string | null, val: (l: Launch) => number = () => 1) {
  const m = new Map<string, number>()
  for (const r of rows) {
    const k = key(r)
    if (!k) continue
    m.set(k, (m.get(k) ?? 0) + val(r))
  }
  return m
}

const PREFS_KEY = 'dashboard-prefs'
type Src = string
type Filters = { yearSel: string; month: string; type: string; cities: string[]; events: string[]; countries: string[]; src: Src }
const NO_COUNTRY = 'Країну не визначено'
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
function loadPrefs(): Partial<Filters> {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')
    // Раніше місто було одне (city) — переносимо в список
    return { ...v, cities: v.cities ? arr(v.cities) : v.city ? [String(v.city)] : [], events: arr(v.events), countries: arr(v.countries) }
  } catch {
    return {}
  }
}

export default function Dashboard({ rows: rawRows, loading, onOpenLaunches }: { rows: Launch[]; loading: boolean; onOpenLaunches: (intent?: LaunchesIntent) => void }) {
  const prefs = useMemo(loadPrefs, [])
  // Таблиця-джерело (робочі таблиці з «Налаштувань») — звужує всі блоки дашборду; вибір показується, якщо таблиць кілька
  useSheets()
  const srcGroups = useMemo(() => sourceGroups(rawRows), [rawRows])
  const [srcSel, setSrc] = useState<Src>(prefs.src ?? '')
  const src = srcGroups.some(([g]) => g === srcSel) ? srcSel : ''
  const allRows = useMemo(() => (src ? rawRows.filter(r => sourceGroup(r.source) === src) : rawRows), [rawRows, src])
  const years = useMemo(() => [...new Set(allRows.map(launchYear))].sort((a, b) => b - a), [allRows])
  const [yearSel, setYearSel] = useState<string>(prefs.yearSel ?? 'auto')
  // За замовчуванням — поточний рік, якщо він є в даних, інакше останній
  const thisYear = new Date().getFullYear()
  const year = yearSel === 'auto' ? String(years.includes(thisYear) ? thisYear : years[0] ?? '') : yearSel
  const rows = useMemo(() => (year ? allRows.filter(r => String(launchYear(r)) === year) : allRows), [allRows, year])
  const [month, setMonth] = useState<string>(prefs.month ?? '')
  const [type, setType] = useState<string>(prefs.type ?? '')
  const [cities, setCities] = useState<string[]>(prefs.cities ?? [])
  const [events, setEvents] = useState<string[]>(prefs.events ?? [])
  const [countries, setCountries] = useState<string[]>(prefs.countries ?? [])
  // Одне вибране місто — його підсвічують графіки; клік по місту в графіку вибирає лише його
  const city = cities.length === 1 ? cities[0] : null
  const setCity = (c: string | null) => setCities(c ? [c] : [])
  // Країну визначаємо за містом через довідник міст мапи (завантажується окремо, не гальмує перший показ)
  const [pack, setPack] = useState<GeoPack | null>(null)
  useEffect(() => { loadGeoPack(isEU).then(setPack, () => {}) }, [])
  const regionName = useMemo(() => new Map((pack?.regions ?? []).map(r => [r.id, r.name])), [pack])
  // Запуск на всю країну («Німеччина», «Germany») замість міста — теж ця країна
  const countryByName = useMemo(() => {
    const m = new Map<string, string>()
    if (pack?.id !== 'eu') return m
    let en: Intl.DisplayNames | null = null
    try { en = new Intl.DisplayNames(['en'], { type: 'region' }) } catch { /* старий браузер */ }
    for (const r of pack.regions) {
      m.set(r.name.toLowerCase(), r.name)
      const e = en?.of(r.id)
      if (e) m.set(e.toLowerCase(), r.name)
    }
    return m
  }, [pack])
  const countryOf = useMemo(() => {
    const cache = new Map<string, string>()
    return (r: Launch): string => {
      const k = r.city ?? ''
      let c = cache.get(k)
      if (c == null) {
        const hit = pack?.match(r.city)
        c = !hit ? countryByName.get(k.trim().toLowerCase()) ?? NO_COUNTRY : pack!.id === 'ua' ? 'Україна' : (hit.region && regionName.get(hit.region)) || NO_COUNTRY
        cache.set(k, c)
      }
      return c
    }
  }, [pack, regionName, countryByName])
  // Одне місто, записане по-різному («Zürich» / «Zurich»), — один рядок, як на мапі: назва, якою його пишуть найчастіше
  const cityName = useMemo(() => {
    const m = new Map<string, string>()
    if (!pack) return m
    const keyOf = new Map<string, string>(), labelOf = new Map<string, string>()
    const votes = new Map<string, Map<string, number>>()
    for (const r of rawRows) {
      const raw = (r.city ?? '').trim()
      if (!raw) continue
      if (!keyOf.has(raw)) { const hit = pack.match(raw); keyOf.set(raw, hit?.key ?? ''); if (hit) labelOf.set(raw, hit.label) }
      const key = keyOf.get(raw)!
      if (!key) continue
      let v = votes.get(key)
      if (!v) votes.set(key, (v = new Map()))
      const label = labelOf.get(raw)!
      v.set(label, (v.get(label) ?? 0) + 1)
    }
    const best = new Map([...votes].map(([k, v]) => [k, [...v].sort((a, b) => b[1] - a[1])[0][0]]))
    for (const [raw, key] of keyOf) if (key) m.set(raw, best.get(key)!)
    return m
  }, [pack, rawRows])
  const cityOf = (r: Launch) => { const raw = (r.city ?? '').trim(); return cityName.get(raw) ?? raw }
  // Вибране місто має кілька написань — таблиця «Запуски» фільтрує за точною назвою, тож його туди не переносимо
  const cityMulti = city != null && [...cityName].some(([raw, n]) => n === city && raw !== city)
  // Фільтри «де і що»: подія, країна, місто
  const evOk = (r: Launch) => !events.length || events.includes(eventName(r))
  const coOk = (r: Launch) => !countries.length || !pack || countries.includes(countryOf(r))
  const place = (r: Launch) => evOk(r) && coOk(r) && (!cities.length || cities.includes(cityOf(r)))
  // «Скинути» можна скасувати протягом кількох секунд
  const [undo, setUndo] = useState<Filters | null>(null)

  // Фільтри зберігаються між переходами на інші вкладки
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ yearSel, month, type, cities, events, countries, src: srcSel }))
    } catch { /* ignore */ }
  }, [yearSel, month, type, cities, events, countries, srcSel])

  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(null), 8000)
    return () => clearTimeout(t)
  }, [undo])

  const resetFilters = () => {
    setUndo({ yearSel, month, type, cities, events, countries, src })
    setMonth(''); setType(''); setCities([]); setEvents([]); setCountries([]); setSrc('')
  }
  const restoreFilters = () => {
    if (!undo) return
    setYearSel(undo.yearSel); setMonth(undo.month); setType(undo.type); setCities(undo.cities); setEvents(undo.events); setCountries(undo.countries); setSrc(undo.src)
    setUndo(null)
  }
  const lastSync = useMemo(() => rawRows.reduce<string | null>((m, r) => (r.spent_synced_at && (!m || r.spent_synced_at > m) ? r.spent_synced_at : m), null), [rawRows])

  const types = useMemo(() => [...new Set(rows.map(r => r.campaign_type).filter(Boolean) as string[])].sort(), [rows])
  // Місяць — за датою старту РК (місяць запуску)
  const months = useMemo(() => [...new Set(rows.map(r => monthKey(r.start_date)).filter(Boolean) as string[])].sort(), [rows])

  // Збережений фільтр, якого вже немає в даних (інший рік, перейменований тип), не повинен «зависати»
  useEffect(() => {
    if (!allRows.length) return
    if (yearSel && yearSel !== 'auto' && !years.includes(Number(yearSel))) setYearSel('auto')
    if (month && !months.includes(month)) setMonth('')
    if (type && !types.includes(type)) setType('')
  }, [allRows.length, months, types, month, type, years, yearSel])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const base = useMemo(() => rows.filter(r => (!type || r.campaign_type === type) && place(r)), [rows, type, cities, events, countries, countryOf, cityName])
  const scoped = useMemo(() => base.filter(r => !month || monthKey(r.start_date) === month), [base, month])
  // Варіанти у списках — лише ті, що існують з урахуванням інших фільтрів, з кількістю запусків
  const count = (list: (string | null)[], selected: string) => {
    const m = new Map<string, number>()
    for (const v of list) if (v) m.set(v, (m.get(v) ?? 0) + 1)
    if (selected && !m.has(selected)) m.set(selected, 0)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'uk'))
  }
  const monthOpts = useMemo(() => count(base.map(r => monthKey(r.start_date)), month), [base, month])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const typeOpts = useMemo(() => count(rows.filter(r => place(r) && (!month || monthKey(r.start_date) === month)).map(r => r.campaign_type), type), [rows, cities, events, countries, countryOf, cityName, month, type])

  // Варіанти подій, міст і країн — з урахуванням року, таблиці, місяця й типу РК, з кількістю запусків
  const pickOpts = useMemo(() => {
    const list = rows.filter(r => (!type || r.campaign_type === type) && (!month || monthKey(r.start_date) === month))
    const opts = (get: (r: Launch) => string, sel: string[], other: (r: Launch) => boolean): PickOption[] => {
      const m = new Map<string, number>()
      for (const r of list) { if (!other(r)) continue; const v = get(r); if (v) m.set(v, (m.get(v) ?? 0) + 1) }
      for (const v of sel) if (!m.has(v)) m.set(v, 0)
      return [...m].map(([value, n]) => ({ value, label: value, count: n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'uk'))
    }
    const ciOk = (r: Launch) => !cities.length || cities.includes(cityOf(r))
    return {
      events: opts(eventName, events, r => coOk(r) && ciOk(r)),
      cities: opts(r => cityOf(r), cities, r => evOk(r) && coOk(r)),
      countries: pack ? opts(countryOf, countries, r => evOk(r) && ciOk(r)) : [],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, type, month, cities, events, countries, countryOf, cityName, pack])
  // Країна — лише коли їх кілька (в українському просторі всі події в Україні)
  const showCountries = pickOpts.countries.filter(o => o.value !== NO_COUNTRY).length > 1 || countries.length > 0

  const today = todayISO()
  const acc = useAccountSpend()
  // Загальні витрати кабінетів учаснику з обмеженим доступом не видно
  const accLimited = useMyAccess().limited
  const kpi = useMemo(() => {
    const active = scoped.filter(r => r.status === 'в показе')
    const spent = scoped.reduce((s, r) => s + (r.spent_usd ?? 0), 0)
    const withSpent = scoped.filter(r => r.spent_usd != null).length
    const events = new Set(scoped.map(r => `${r.event_name}|${cityOf(r)}|${r.event_date}`)).size
    const cities = new Set(scoped.map(cityOf).filter(c => c && c !== 'Україна')).size
    return {
      total: scoped.length,
      active: active.length,
      spent,
      withSpent,
      events,
      cities,
    }
  }, [scoped])

  // Тренди для KPI: по місяцях старту РК (без фільтра місяця)
  const trend = useMemo(() => {
    const n = new Map<string, number>(), sp = new Map<string, number>()
    for (const r of base) {
      const k = monthKey(r.start_date)
      if (!k) continue
      n.set(k, (n.get(k) ?? 0) + 1)
      sp.set(k, (sp.get(k) ?? 0) + (r.spent_usd ?? 0))
    }
    return { n: months.map(k => n.get(k) ?? 0), sp: months.map(k => sp.get(k) ?? 0) }
  }, [base, months])

  // Кількість запусків за місяцем старту РК з розбивкою за категоріями бюджету
  const launchesByMonth = useMemo(() => {
    const m = new Map<string, Record<string, number>>()
    for (const r of base) {
      const k = monthKey(r.start_date)
      if (!k) continue
      const v = m.get(k) ?? {}
      const c = budgetCategory(r.campaign_type)
      v[c] = (v[c] ?? 0) + 1
      m.set(k, v)
    }
    const data: StackDatum[] = months.map(k => {
      const v = m.get(k) ?? {}
      return { key: k, label: monthLabel(k), hint: monthLabel(k, true), values: v, total: Object.values(v).reduce((a, n) => a + n, 0) }
    })
    const series = BUDGET_CATEGORIES.filter(c => c.key !== 'other' || data.some(d => d.values.other))
    return { data, series }
  }, [base, months])

  // Витрати по роках запуску (дата старту РК) — з урахуванням фільтрів типу РК і міста, але по всіх роках
  const spentByYear = useMemo(() => {
    const list = allRows.filter(r => (!type || r.campaign_type === type) && place(r))
    const m = new Map<number, { spent: number; withSpent: number; total: number }>()
    for (const r of list) {
      const y = launchYear(r)
      const e = m.get(y) ?? { spent: 0, withSpent: 0, total: 0 }
      e.total++
      if (r.spent_usd != null) { e.spent += r.spent_usd; e.withSpent++ }
      m.set(y, e)
    }
    const items = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([y, v]) => ({ year: y, ...v }))
    return { items, sum: items.reduce((s, i) => s + i.spent, 0), max: Math.max(1, ...items.map(i => i.spent)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allRows, type, cities, events, countries, countryOf, cityName])

  // Витрати за категоріями бюджету по місяцях старту РК (стовпчики з накопиченням)
  const budgetByMonth = useMemo(() => {
    const m = new Map<string, Record<string, number>>()
    for (const r of base) {
      const k = monthKey(r.start_date)
      if (!k || r.spent_usd == null) continue
      const v = m.get(k) ?? {}
      const c = budgetCategory(r.campaign_type)
      v[c] = (v[c] ?? 0) + r.spent_usd
      m.set(k, v)
    }
    const data: StackDatum[] = months.map(k => {
      const v = m.get(k) ?? {}
      return { key: k, label: monthLabel(k), hint: monthLabel(k, true), values: Object.fromEntries(Object.entries(v).map(([c, n]) => [c, Math.round(n)])), total: Math.round(Object.values(v).reduce((a, n) => a + n, 0)) }
    })
    const series = BUDGET_CATEGORIES.filter(c => c.key !== 'other' || data.some(d => d.values.other))
    return { data, series }
  }, [base, months])

  const topCities: Datum[] = useMemo(() => {
    const m = group(rows.filter(r => (!type || r.campaign_type === type) && (!month || monthKey(r.start_date) === month) && evOk(r) && coOk(r)), cityOf)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => ({ key: k, label: k, value: v }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, type, month, events, countries, countryOf, cityName])

  // Витрати Meta по містах (фільтр міста не застосовуємо, щоб обране місто підсвічувалось серед інших)
  const spentByCity = useMemo(() => {
    const list = rows.filter(r => r.spent_usd != null && (!type || r.campaign_type === type) && (!month || monthKey(r.start_date) === month) && evOk(r) && coOk(r))
    const sum = group(list, cityOf, r => r.spent_usd ?? 0)
    const cnt = group(list, cityOf)
    const all = [...sum.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
    const total = all.reduce((s, [, v]) => s + v, 0)
    const top: Datum[] = all.slice(0, 15).map(([k, v]) => ({
      key: k, label: k, value: Math.round(v),
      hint: `${fmtNum(cnt.get(k) ?? 0)} запусків · ${total ? ((v / total) * 100).toFixed(1).replace('.', ',') : 0}% витрат`,
    }))
    return { top, cities: all.length, total }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, type, month, events, countries, countryOf, cityName])

  // Витрати Meta за категоріями бюджету (організатор / ТЕАТР.ОРГ / Карабас / іміджева)
  const spentByBudget = useMemo(() => {
    const list = scoped.filter(r => r.spent_usd != null)
    const total = list.reduce((s, r) => s + (r.spent_usd ?? 0), 0)
    const agg = new Map<string, { sum: number; n: number; types: Set<string> }>()
    for (const r of list) {
      const k = budgetCategory(r.campaign_type)
      const e = agg.get(k) ?? { sum: 0, n: 0, types: new Set<string>() }
      e.sum += r.spent_usd ?? 0
      e.n++
      if (r.campaign_type) e.types.add(r.campaign_type)
      agg.set(k, e)
    }
    const data: Datum[] = BUDGET_CATEGORIES.filter(c => agg.get(c.key)?.sum)
      .map(c => {
        const e = agg.get(c.key)
        const share = total && e ? ((e.sum / total) * 100).toFixed(1).replace('.', ',') : '0'
        return {
          key: c.key,
          label: c.label,
          value: Math.round(e?.sum ?? 0),
          hint: `${fmtNum(e?.n ?? 0)} запусків · ${share}%` + (c.key === 'other' && e ? ` · типи: ${[...e.types].join(', ')}` : ''),
        }
      })
    return { data, total }
  }, [scoped])

  const byType: Datum[] = useMemo(() => {
    const m = group(scoped, r => r.campaign_type)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, label: k, value: v }))
  }, [scoped])

  const topEvents: Datum[] = useMemo(() => {
    const m = group(scoped, r => r.event_name)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => ({ key: k, label: k, value: v }))
  }, [scoped])

  const attention = useMemo(() => {
    const overdue = allRows.filter(r => r.status === 'в показе' && r.event_date && r.event_date < today)
    const noReport = allRows.filter(r => needsReport(r) && r.is_launched && !r.is_reported && r.event_date && r.event_date < today && r.event_date >= shiftDays(today, -30))
    return { overdue, noReport }
  }, [allRows, today])

  const upcoming = useMemo(
    () =>
      allRows
        .filter(r => r.status === 'в показе' && r.event_date && r.event_date >= today)
        // найближчі — за датою, а в межах дня — за часом початку (події без часу — в кінці дня)
        .sort((a, b) => {
          const ka = `${a.event_date} ${a.event_time ?? '99:99'}`
          const kb = `${b.event_date} ${b.event_time ?? '99:99'}`
          return ka < kb ? -1 : ka > kb ? 1 : 0
        })
        .slice(0, 12),
    [allRows, today],
  )

  if (loading && !rawRows.length) return <div className="splash inline"><div className="spinner" /></div>

  const filtersOn = month || type || cities.length || events.length || countries.length || src
  /** Підпис блоку, на який не діє частина фільтрів (щоб цифри не здавались помилкою) */
  const noCityNote = cities.length ? `фільтр «Міста» тут не діє — показано всі міста${events.length || countries.length ? ' обраних подій і країн' : ''}${city ? ', обране підсвічено' : ''}` : ''
  const noMonthNote = month ? `фільтр місяця тут не діє — обраний ${monthLabel(month, true).toLowerCase()} підсвічено` : ''
  const NoFilters = ({ what = 'усі запуски' }: { what?: string }) => <span className="scope-note" title="Цей блок показує дані без фільтрів дашборда">{what} · без фільтрів</span>
  // Таблиця «Запуски» відкривається з тими самими фільтрами, щоб не експортувати зайві рядки
  // Події, кілька міст, країни і місто з кількома написаннями таблиця фільтрувати не вміє — передаємо точний набір запусків
  const scopeLabels = [
    events.length && `${events.length > 1 ? 'події' : 'подія'}: ${events.join(', ')}`,
    (cities.length > 1 || cityMulti) && `${cities.length > 1 ? 'міста' : 'місто'}: ${cities.join(', ')}`,
    countries.length && `${countries.length > 1 ? 'країни' : 'країна'}: ${countries.join(', ')}`,
  ].filter((x): x is string => !!x)
  const openTable = () => onOpenLaunches({
    fromDashboard: { year, count: scoped.length },
    src, type, city: cities.length === 1 && !cityMulti ? cities[0] : '', startMonth: month, status: '', period: 'all', flag: '',
    scope: scopeLabels.length ? { ids: scoped.map(r => r.id), labels: scopeLabels } : undefined,
  })
  return (
    <div className="page dashboard">
      <div className="page-head">
        <div>
          <h1>Дашборд запусків</h1>
          <p className="muted">Огляд рекламних кампаній Карабас {year ? `· ${year} рік` : '· усі роки'}{src ? ` · ${groupLabel(src)}` : ''}</p>
        </div>
        <p className="live-status muted small" role="status">
          {loading ? <><span className="spinner tiny" aria-hidden="true" />Оновлення даних…</> : <><span className="live-dot" aria-hidden="true" />Оновлюється наживо</>}
          {lastSync && <span className="nowrap">· витрати Meta на {fmtDateTime(lastSync)}</span>}
        </p>
      </div>

      <div className="filter-bar">
        <div className="seg" role="group" aria-label="Рік">
          {years.map(y => (
            <button key={y} className={year === String(y) ? 'on' : ''} onClick={() => { setYearSel(String(y)); setMonth('') }}>{y}</button>
          ))}
          <button className={year === '' ? 'on' : ''} onClick={() => { setYearSel(''); setMonth('') }}>Усі</button>
        </div>
        <label className="select-wrap">
          <Icon name="calendar" size={16} />
          <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Місяць запуску">
            <option value="">Усі місяці запуску</option>
            {monthOpts.map(([m, n]) => <option key={m} value={m}>Запуск: {monthLabel(m, true).toLowerCase()} · {n}</option>)}
          </select>
        </label>
        <label className="select-wrap">
          <Icon name="filter" size={16} />
          <select value={type} onChange={e => setType(e.target.value)} aria-label="Тип РК">
            <option value="">Усі типи РК</option>
            {typeOpts.map(([t, n]) => <option key={t} value={t}>{t} · {n}</option>)}
          </select>
        </label>
        {srcGroups.length > 1 && (
          <label className="select-wrap">
            <Icon name="table" size={16} />
            <select value={src} onChange={e => setSrc(e.target.value)} aria-label="Таблиця">
              <option value="">Усі таблиці</option>
              {srcGroups.map(([g, n]) => <option key={g} value={g}>{groupLabel(g)} · {n}</option>)}
            </select>
          </label>
        )}
        <MultiPick label="Події" allText="Усі події" options={pickOpts.events} value={events} onChange={setEvents} icon="ticket" />
        <MultiPick label="Міста" allText="Усі міста" options={pickOpts.cities} value={cities} onChange={setCities} icon="search" />
        {showCountries && <MultiPick label="Країни" allText="Усі країни" options={pickOpts.countries} value={countries} onChange={setCountries} icon="filter" />}
        {filtersOn ? (
          <button className="btn ghost small" onClick={resetFilters}>Скинути</button>
        ) : undo ? (
          <button className="btn ghost small" onClick={restoreFilters}><Icon name="arrowLeft" size={16} />Повернути фільтри</button>
        ) : null}
        <span className="filter-hint muted small">Клік по стовпчику чи рядку графіка теж фільтрує</span>
        <button className="btn small filter-open" onClick={openTable} title='Відкрити таблицю «Запуски» з усіма фільтрами дашборда (рік, таблиця, місяць запуску, тип РК, події, міста, країни) — експорт дасть ті самі запуски'>
          {filtersOn ? `Ці ${fmtNum(scoped.length)} у таблиці` : 'Відкрити таблицю'}<Icon name="arrowRight" size={16} />
        </button>
      </div>

      {rawRows.length > 0 && scoped.length === 0 && (
        <div className="card empty-filter" role="status">
          <b>За обраними фільтрами запусків немає.</b>
          <span className="muted">Спробуйте іншу таблицю, місяць чи тип РК або скиньте фільтри.</span>
          {filtersOn && <button className="btn small" onClick={resetFilters}>Скинути фільтри</button>}
        </div>
      )}

      <section className="kpis">
        <Kpi label="Запусків" value={fmtNum(kpi.total)} sub={`${fmtNum(kpi.events)} подій · ${fmtNum(kpi.cities)} міст`} spark={trend.n} />
        <div className="kpi card accent">
          <span className="kpi-label">Зараз у показі</span>
          <span className="kpi-value">{fmtNum(kpi.active)}</span>
          {accLimited ? null : acc.rows ? (
            <div className="kpi-acc" title={acc.error ? `Не вдалося оновити: ${acc.error}` : 'Фактичні витрати за вчора з кабінетів Meta (без урахування фільтрів)'}>
              <span className="kpi-acc-total">Вчора {fmtDate(acc.day, true)}: <b>{fmtMoney(acc.total)}</b></span>
              <span className="kpi-acc-note">фактично з усіх кабінетів · без фільтрів</span>
              {acc.rows.map((r, i) => (
                <span key={r.account_id} className="kpi-acc-row">
                  <span>Кабінет {i + 1}{r.account_name && <span className="kpi-acc-name"> · {r.account_name}</span>}</span>
                  <b>{fmtMoney(Number(r.spend))}</b>
                </span>
              ))}
            </div>
          ) : (
            <span className="kpi-sub">{acc.error ? 'Витрати за вчора недоступні' : 'Витрати за вчора…'}</span>
          )}
        </div>
        <Kpi label="Бюджет запусків (Meta)" value={fmtMoney(Math.round(kpi.spent))} sub={`усі витрати запусків${month ? ` зі стартом у ${monthLabel(month, true).toLowerCase()}` : ', згрупованих за місяцем старту РК'} · ${fmtNum(kpi.withSpent)} груп`} spark={trend.sp}
          title="Скільки Meta витратила на ці запуски за весь час показу; запуск рахується в місяці старту РК, навіть якщо гроші витрачено пізніше. Фактичні витрати по днях — у вкладці «Динаміка»" />
      </section>

      {(attention.overdue.length > 0 || attention.noReport.length > 0) && (
        <section className="card attention">
          <h3><Icon name="alert" /> Потребують уваги <NoFilters what={'усі запуски всіх років'} /></h3>
          <div className="attention-grid">
            <AttentionItem tone="critical" count={attention.overdue.length} title="Подія минула, РК ще «в показі»" items={attention.overdue}
              onOpen={id => onOpenLaunches({ openId: id })} onShowAll={() => onOpenLaunches({ status: 'в показе', period: 'past', flag: '' })} />
            <AttentionItem tone="serious" count={attention.noReport.length} title="Без звіту (події за останні 30 днів)" items={attention.noReport}
              onOpen={id => onOpenLaunches({ openId: id })} onShowAll={() => onOpenLaunches({ status: '', period: 'past', flag: 'not_reported' })} />
          </div>
          <button className="btn small" onClick={openTable} title="Відкрити таблицю «Запуски» з усіма фільтрами дашборда">{filtersOn ? `Таблиця з фільтрами дашборда · ${fmtNum(scoped.length)}` : 'Відкрити таблицю запусків'} <Icon name="arrowRight" size={16} /></button>
        </section>
      )}

      <h2 className="section-title">Бюджет запусків Meta <span className="section-sub">за місяцем старту РК · фактичні витрати по днях — у «Динаміці»</span></h2>

      <section className="grid-2 spend-overview">
        <div className="card">
          <div className="card-head">
            <h3>По роках, {curLabel()}</h3>
            <span className="muted small">разом {fmtMoney(Math.round(spentByYear.sum))}{type || cities.length || events.length || countries.length ? ' · з урахуванням фільтрів' : ''}</span>
          </div>
          <ul className="year-spend">
            {spentByYear.items.map(i => (
              <li key={i.year}>
                <button
                  type="button"
                  className={'ys-row' + (year === String(i.year) ? ' active' : '') + (year && year !== String(i.year) ? ' dim' : '')}
                  onClick={() => { setYearSel(String(i.year)); setMonth('') }}
                  title={`Запуски ${i.year} (за датою старту РК): ${fmtMoney(Math.round(i.spent))}, дані по ${i.withSpent} з ${i.total} запусків`}
                >
                  <span className="ys-year">{i.year}</span>
                  <span className="ys-track"><span className="ys-fill" style={{ width: `${(i.spent / spentByYear.max) * 100}%` }} /></span>
                  <span className="ys-value">{fmtMoney(Math.round(i.spent))}</span>
                  <span className="ys-cov muted small">{fmtNum(i.withSpent)} з {fmtNum(i.total)} запусків</span>
                </button>
              </li>
            ))}
          </ul>
          {spentByYear.items.some(i => i.year <= 2023) && (
            <p className="muted small ys-note">Meta зберігає статистику лише з 14.10.2023, тому за 2023 рік витрати неповні.</p>
          )}
        </div>
        <div className="card">
          <div className="card-head">
            <h3>За категоріями бюджету, {curLabel()}</h3>
            <span className="muted small">разом {fmtMoney(Math.round(spentByBudget.total))} · за обраним роком і фільтрами</span>
          </div>
          {spentByBudget.total ? (
            <ul className="budget-cats">
              {spentByBudget.data.map(d => {
                const pct = spentByBudget.total ? (d.value / spentByBudget.total) * 100 : 0
                return (
                  <li key={d.key} className={'bc-row bc-' + d.key} title={`${d.label}: ${fmtMoney(d.value)} · ${d.hint}`}>
                    <span className="bc-label">{d.label}</span>
                    <span className="bc-track"><span className="bc-fill" style={{ width: `${pct}%` }} /></span>
                    <span className="bc-value">{fmtMoney(d.value)}</span>
                    <span className="bc-share muted small">{pct.toFixed(1).replace('.', ',')}%</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="muted">Немає даних про витрати Meta за цей період</p>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Категорії бюджету по місяцях, {curLabel()}</h3>
          <span className="muted small">за місяцем старту РК</span>
          {noMonthNote && <span className="scope-note wide">{noMonthNote}</span>}
        </div>
        <StackedColumnChart
          data={budgetByMonth.data}
          series={budgetByMonth.series}
          height={260}
          emptyText="Немає даних про витрати Meta за цей період"
          ariaLabel="Витрати Meta за місяцем старту реклами з розбивкою за категоріями бюджету"
          format={n => withSymbol(fmtNum(n))}
          highlightKey={month || null}
          onSelect={k => setMonth(month === k ? '' : k)}
        />
      </section>

      <section className="card">
        <div className="card-head">
          <h3>По містах, {curLabel()}</h3>
          <span className="muted small">
            {spentByCity.cities > spentByCity.top.length ? `топ-${spentByCity.top.length} з ${spentByCity.cities} міст` : `${spentByCity.cities} міст`} · разом {fmtMoney(Math.round(spentByCity.total))}
          </span>
          {noCityNote && <span className="scope-note wide">{noCityNote}</span>}
        </div>
        {spentByCity.top.length ? (
          <div className="city-spend">
            <BarList data={spentByCity.top} format={n => withSymbol(fmtNum(n))} activeKey={city} onSelect={k => setCity(city === k ? null : k)} />
          </div>
        ) : (
          <p className="muted">Немає даних про витрати Meta за цей період</p>
        )}
      </section>

      <h2 className="section-title">Запуски</h2>

      <section className="card">
        <div className="card-head">
          <h3>За місяцем запуску</h3>
          <span className="muted small">кількість запусків за датою старту РК</span>
          {noMonthNote && <span className="scope-note wide">{noMonthNote}</span>}
        </div>
        <StackedColumnChart
          data={launchesByMonth.data}
          series={launchesByMonth.series}
          height={260}
          emptyText="Немає запусків за цей період"
          ariaLabel="Кількість запусків за місяцем старту реклами з розбивкою за категоріями бюджету"
          format={n => fmtNum(n)}
          highlightKey={month || null}
          onSelect={k => setMonth(month === k ? '' : k)}
        />
      </section>

      <section className="grid-3">
        <div className="card">
          <div className="card-head"><h3>Топ-10 міст</h3><span className="muted small">за кількістю запусків</span>{noCityNote && <span className="scope-note wide">{noCityNote}</span>}</div>
          <BarList data={topCities} activeKey={city} onSelect={k => setCity(city === k ? null : k)} />
        </div>
        <div className="card">
          <div className="card-head"><h3>Типи РК</h3></div>
          <BarList data={byType} activeKey={type || null} onSelect={k => setType(type === k ? '' : k)} />
        </div>
        <div className="card">
          <div className="card-head"><h3>Найчастіші події</h3></div>
          <BarList data={topEvents} />
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Найближчі події з активною РК <NoFilters /></h3>
          <span className="muted small">{upcoming.length ? `найближчі ${upcoming.length}` : ''}</span>
        </div>
        {upcoming.length === 0 ? (
          <p className="muted">Немає активних кампаній на майбутні події.</p>
        ) : (
          <ul className="upcoming">
            {upcoming.map(r => {
              const d = daysUntil(r.event_date)
              return (
                <li key={r.id}>
                  <button type="button" className="up-row" onClick={() => onOpenLaunches({ openId: r.id })} title="Відкрити картку запуску">
                    <span className={'days ' + (d !== null && d <= 3 ? 'soon' : '')}>
                      {d === 0 ? <b className="days-today">сьогодні</b> : <><b>{d}</b><span>{plural(d ?? 0, 'день', 'дні', 'днів')}</span></>}
                    </span>
                    <span className="up-main">
                      <b>{r.event_name}</b>
                      <span className="muted small">{fmtDate(r.event_date)}{r.event_time && <>, <b className="up-time" title={`Час події ${eventTimeSource(r.event_time_source)}`}>{r.event_time}</b></>} · {r.city} · {r.campaign_type}</span>
                    </span>
                    <span className="up-budget">{r.daily_budget ? fmtMoney(r.daily_budget) + '/д' : r.total_budget ? fmtMoney(r.total_budget) : '—'}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}

function Kpi({ label, value, sub, accent, spark, title }: { label: string; value: string; sub?: string; accent?: boolean; spark?: number[]; title?: string }) {
  return (
    <div className={'kpi card' + (accent ? ' accent' : '')} title={title}>
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      {sub && <span className="kpi-sub">{sub}</span>}
      {spark && <Sparkline values={spark} />}
    </div>
  )
}

function AttentionItem({ tone, count, title, items, onOpen, onShowAll }: { tone: string; count: number; title: string; items: Launch[]; onOpen: (id: number) => void; onShowAll: () => void }) {
  if (!count)
    return (
      <div className="att att-zero">
        <div className="att-summary">
          <span className="att-count">0</span>
          <span className="att-title">{title}</span>
          <Icon name="check" size={16} className="att-ok" />
        </div>
      </div>
    )
  return (
    <details className={'att att-' + tone}>
      <summary>
        <span className="att-count">{count}</span>
        <span className="att-title">{title}</span>
        <Icon name="arrowRight" size={16} className="att-chev" />
      </summary>
      <ul>
        {items.slice(0, 15).map(r => (
          <li key={r.id}>
            <button type="button" className="att-link" onClick={() => onOpen(r.id)}>
              <span className="muted">{r.year} №{launchNo(r)}</span> {r.event_name} · {r.city} · {fmtDate(r.event_date)}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn small att-all" onClick={onShowAll}>
        {items.length > 15 ? `Усі ${items.length} у таблиці` : 'Показати в таблиці'} <Icon name="arrowRight" size={16} />
      </button>
    </details>
  )
}

export function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b === 1) return one
  if (b >= 2 && b <= 4) return few
  return many
}

function shiftDays(iso: string, d: number) {
  const t = new Date(iso + 'T00:00:00Z')
  t.setUTCDate(t.getUTCDate() + d)
  return t.toISOString().slice(0, 10)
}
