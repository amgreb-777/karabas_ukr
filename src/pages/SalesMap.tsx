import { useEffect, useMemo, useState } from 'react'
import type { Launch } from '../types'
import GeoMap, { type MapPoint } from '../components/GeoMap'
import MultiPick, { type PickOption } from '../components/MultiPick'
import { Icon } from '../components/Icon'
import { loadGeoPack, type GeoPack } from '../lib/geo/pack'
import { isMulti } from '../lib/geo/match'
import { isEU } from '../lib/brand'
import { BUDGET_CATEGORIES } from '../lib/budget'
import { displayCurrency, fmtMoney, loadRates, ratesLoaded, useMoneyVersion } from '../lib/money'
import { download, fmtDate, fmtNum, launchNo } from '../lib/format'
import {
  EMPTY_FILTER, METRICS, aggregate, emptyAgg, filterCount, eventName, launchParts, launchPasses, metaLabel, metricValue, partPasses, periodRange,
  type Agg, type MapFilter, type Metric, type Part,
} from '../lib/salesMap'

const KEY = 'salesMap.filter'
function loadFilter(): MapFilter {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return v && typeof v === 'object' ? { ...EMPTY_FILTER, ...v } : EMPTY_FILTER
  } catch { return EMPTY_FILTER }
}

const fmtRoas = (v: number | null) => (v == null ? '—' : fmtNum(v, v < 10 ? 1 : 0) + '×')
function fmtMetric(m: Metric, v: number | null): string {
  if (v == null) return '—'
  switch (m) {
    case 'spend': case 'revenue': return fmtMoney(v)
    case 'cpt': return fmtMoney(v)
    case 'roas': return fmtRoas(v)
    default: return fmtNum(v)
  }
}

/** Колір якості для відносних метрик: 0 — гірше (червоний), 0.5 — нейтральний, 1 — краще (зелений). */
const qualityColor = (t: number) =>
  t < 0.5
    ? `color-mix(in srgb, var(--critical) ${Math.round((0.5 - t) * 200)}%, var(--map-mid))`
    : `color-mix(in srgb, var(--good) ${Math.round((t - 0.5) * 200)}%, var(--map-mid))`

/** Межі для відносних метрик без викидів: 10-й і 90-й перцентилі. */
function robustRange(vals: number[]): [number, number] {
  const v = vals.filter(x => isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return [0, 1]
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))]
  const lo = q(0.1), hi = q(0.9)
  return hi > lo ? [lo, hi] : [v[0], v[v.length - 1] || v[0] + 1]
}

interface EventRow { key: string; name: string; date: string | null; venue: string | null; sold: number | null; revenue: number | null; spend: number; launches: Launch[] }

export default function SalesMap({ rows, loading }: { rows: Launch[]; loading: boolean }) {
  const [pack, setPack] = useState<GeoPack | null>(null)
  const [packError, setPackError] = useState<string | null>(null)
  const [f, setF] = useState<MapFilter>(loadFilter)
  const [sel, setSel] = useState<string | null>(null)
  const [side, setSide] = useState<'cities' | 'regions'>('cities')
  const [showAll, setShowAll] = useState(false)
  const [more, setMore] = useState(() => filterCount(loadFilter()) > 1)
  const money = useMoneyVersion()
  const cur = displayCurrency()

  useEffect(() => { loadGeoPack(isEU).then(setPack, e => setPackError(String(e?.message ?? e))) }, [])
  // Виручка в гривнях — для іншої валюти показу потрібні курси НБУ
  // Звіти продажів бувають у PLN, CHF, EUR… — курси потрібні завжди, коли валюта звіту інша
  useEffect(() => { if (!ratesLoaded()) loadRates().catch(() => {}) }, [cur])
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(f)) } catch { /* приватний режим */ } }, [f])

  const set = <K extends keyof MapFilter>(k: K, v: MapFilter[K]) => setF(prev => ({ ...prev, [k]: v }))

  const parts = useMemo(() => {
    void money
    if (!pack) return []
    const list = rows.flatMap(l => launchParts(l, pack.match))
    // Одне місто різними написаннями (Kraków / Krakow / Краків) — одна точка з найчастішою назвою
    const votes = new Map<string, Map<string, number>>()
    for (const p of list) if (p.hit) {
      let m = votes.get(p.hit.key)
      if (!m) votes.set(p.hit.key, (m = new Map()))
      m.set(p.hit.label, (m.get(p.hit.label) ?? 0) + 1)
    }
    const best = new Map([...votes].map(([k, m]) => [k, [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]]))
    return list.map(p => (p.hit && best.get(p.hit.key) !== p.hit.label ? { ...p, hit: { ...p.hit, label: best.get(p.hit.key)! } } : p))
  }, [rows, pack, money])

  const regionName = useMemo(() => new Map((pack?.regions ?? []).map(r => [r.id, r.name])), [pack])

  // ---- варіанти фільтрів (з кількістю запусків) ----
  const opts = useMemo(() => {
    const count = (get: (p: Part) => string[]) => {
      const m = new Map<string, Set<number>>()
      for (const p of parts) for (const v of get(p)) { if (!v) continue; let s = m.get(v); if (!s) m.set(v, (s = new Set())); s.add(p.launch.id) }
      return m
    }
    const toOpts = (m: Map<string, Set<number>>, label = (v: string) => v): PickOption[] =>
      [...m].map(([value, s]) => ({ value, label: label(value), count: s.size })).sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label, 'uk'))
    const cityLabel = new Map<string, string>()
    for (const p of parts) if (p.hit) cityLabel.set(p.hit.key, p.hit.label)
    const years = [...new Set(parts.map(p => p.date?.slice(0, 4)).filter(Boolean) as string[])].sort().reverse()
    return {
      types: toOpts(count(p => [p.launch.campaign_type ?? ''])),
      statuses: toOpts(count(p => [p.launch.status])),
      meta: toOpts(count(p => [metaLabel(p.launch)])),
      organizers: toOpts(count(p => p.organizers)),
      regions: toOpts(count(p => [p.hit?.region ?? '']), v => regionName.get(v) ?? v),
      cities: toOpts(count(p => [p.hit?.key ?? '']), v => cityLabel.get(v) ?? v),
      events: toOpts(count(p => [eventName(p.launch)])),
      years,
    }
  }, [parts, regionName])

  // ---- фільтрування й підсумки ----
  const terms = useMemo(() => f.q.toLowerCase().split(/\s+/).filter(Boolean), [f.q])
  const range = periodRange(f)
  const base = useMemo(
    () => parts.filter(p => launchPasses(p.launch, f, terms) && partPasses(p, { ...f, regions: [], cities: [] }, range)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parts, f, terms, range[0], range[1]],
  )
  const filtered = useMemo(
    () => (f.regions.length || f.cities.length ? base.filter(p => partPasses(p, { ...EMPTY_FILTER, regions: f.regions, cities: f.cities }, ['', ''])) : base),
    [base, f.regions, f.cities],
  )

  const total = useMemo(() => aggregate(filtered, () => ({ key: 'all', label: '' })).get('all') ?? emptyAgg('all', ''), [filtered])
  const placedTotal = useMemo(() => aggregate(filtered.filter(p => p.hit), () => ({ key: 'all', label: '' })).get('all') ?? emptyAgg('all', ''), [filtered])
  const cityAgg = useMemo(() => aggregate(filtered.filter(p => p.hit), p => ({ key: p.hit!.key, label: p.hit!.label })), [filtered])
  // Регіони — без фільтра регіонів/міст, щоб можна було вибрати інший регіон
  const regionAgg = useMemo(() => aggregate(base.filter(p => p.hit?.region), p => ({ key: p.hit!.region!, label: regionName.get(p.hit!.region!) ?? p.hit!.region! })), [base, regionName])
  const cityGeo = useMemo(() => {
    const m = new Map<string, { x: number; y: number; region: string | null }>()
    for (const p of parts) if (p.hit && !m.has(p.hit.key)) m.set(p.hit.key, { x: p.hit.x, y: p.hit.y, region: p.hit.region })
    return m
  }, [parts])

  const unplaced = useMemo(() => {
    const list = filtered.filter(p => !p.hit)
    const agg = aggregate(list, () => ({ key: 'none', label: '' })).get('none') ?? emptyAgg('none', '')
    const byName = new Map<string, { name: string; launches: Set<number>; spend: number; multi: boolean }>()
    for (const p of list) {
      const name = p.cityRaw.trim() || 'Місто не вказано'
      const k = name.toLowerCase()
      const g = byName.get(k) ?? { name, launches: new Set<number>(), spend: 0, multi: !p.cityRaw.trim() || isMulti(p.cityRaw) }
      g.launches.add(p.launch.id)
      g.spend += p.spend
      byName.set(k, g)
    }
    const names = [...byName.values()].sort((a, b) => b.spend - a.spend || b.launches.size - a.launches.size)
    return { agg, names, unknown: names.filter(n => !n.multi) }
  }, [filtered])

  // ---- мапа ----
  const metric = METRICS.find(m => m.key === f.metric) ?? METRICS[0]
  const { points, regionShade, legend } = useMemo(() => {
    const cities = [...cityAgg.values()]
    const vals = cities.map(a => metricValue(a, metric.key))
    const regionVals = [...regionAgg.values()].map(a => [a.key, metricValue(a, metric.key)] as const)
    const shade = new Map<string, number | null>()
    let pts: MapPoint[]
    let legendLo = '', legendHi = ''
    if (metric.ratio) {
      const [lo, hi] = robustRange(vals.filter((v): v is number => v != null))
      const t = (v: number) => { const x = Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1))); return metric.lowerBetter ? 1 - x : x }
      const maxSpend = Math.max(1e-9, ...cities.map(a => a.salesSpend || a.spend))
      pts = cities.map((a, i) => {
        const v = vals[i]
        return { key: a.key, label: a.label, ...cityGeo.get(a.key)!, size: (a.salesSpend || a.spend) / maxSpend, color: v == null ? 'var(--map-none)' : qualityColor(t(v)), valueText: fmtMetric(metric.key, v) }
      })
      const [rlo, rhi] = robustRange(regionVals.map(r => r[1]).filter((v): v is number => v != null))
      for (const [k, v] of regionVals) {
        if (v == null) { shade.set(k, null); continue }
        const x = Math.min(1, Math.max(0, (v - rlo) / (rhi - rlo || 1)))
        shade.set(k, metric.lowerBetter ? 1 - x : x)
      }
      legendLo = metric.lowerBetter ? fmtMetric(metric.key, hi) : fmtMetric(metric.key, lo)
      legendHi = metric.lowerBetter ? fmtMetric(metric.key, lo) : fmtMetric(metric.key, hi)
    } else {
      const max = Math.max(1e-9, ...vals.map(v => v ?? 0))
      pts = cities.map((a, i) => {
        const v = vals[i] ?? 0
        return { key: a.key, label: a.label, ...cityGeo.get(a.key)!, size: v / max, color: v > 0 ? undefined : 'var(--map-none)', valueText: fmtMetric(metric.key, v) }
      })
      const rmax = Math.max(1e-9, ...regionVals.map(r => r[1] ?? 0))
      for (const [k, v] of regionVals) shade.set(k, v ? Math.sqrt(v / rmax) : null)
      legendLo = fmtMetric(metric.key, 0)
      legendHi = fmtMetric(metric.key, rmax)
    }
    return { points: pts.filter(p => p.x != null), regionShade: shade, legend: { lo: legendLo, hi: legendHi } }
  }, [cityAgg, regionAgg, metric, cityGeo])

  // ---- рейтинг ----
  const ranking = useMemo(() => {
    const src = side === 'cities' ? [...cityAgg.values()] : [...regionAgg.values()].filter(a => !f.regions.length || f.regions.includes(a.key))
    const v = (a: Agg) => metricValue(a, metric.key)
    return src.sort((a, b) => {
      const x = v(a), y = v(b)
      if (x == null && y == null) return b.spend - a.spend
      if (x == null) return 1
      if (y == null) return -1
      return metric.lowerBetter ? x - y : y - x
    })
  }, [side, cityAgg, regionAgg, metric, f.regions])
  const rankMax = Math.max(1e-9, ...ranking.map(a => Math.abs(metricValue(a, metric.key) ?? 0)))

  // ---- вибране місто: події ----
  const selAgg = sel ? cityAgg.get(sel) ?? null : null
  const selEvents = useMemo<EventRow[]>(() => {
    if (!sel) return []
    const m = new Map<string, EventRow>()
    for (const p of filtered) {
      if (p.hit?.key !== sel) continue
      const k = p.salesKey ?? 'l:' + p.launch.id
      const e = m.get(k) ?? { key: k, name: p.launch.event_name ?? '—', date: p.date, venue: p.launch.venue ?? null, sold: null, revenue: null, spend: 0, launches: [] }
      if (p.sold != null) e.sold = Math.max(e.sold ?? 0, p.sold)
      if (p.revenue != null) e.revenue = Math.max(e.revenue ?? 0, p.revenue)
      e.spend += p.spend
      if (!e.launches.some(l => l.id === p.launch.id)) e.launches.push(p.launch)
      m.set(k, e)
    }
    return [...m.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
  }, [sel, filtered])

  const tipBody = (a: Agg | undefined, sub?: string) =>
    a ? (
      <>
        <strong>{a.label}</strong>
        {sub && <span className="muted small">{sub}</span>}
        <dl>
          <dt>Витрати</dt><dd>{fmtMoney(a.spend)}</dd>
          <dt>Продано</dt><dd>{a.hasSales ? fmtNum(a.sold) : '—'}</dd>
          <dt>Виручка</dt><dd>{a.hasSales ? fmtMoney(a.revenue) : '—'}</dd>
          <dt title="Виручка / витрати подій із продажами">Вир. / витр.</dt><dd>{fmtRoas(metricValue(a, 'roas'))}</dd>
          <dt>На квиток</dt><dd>{fmtMetric('cpt', metricValue(a, 'cpt'))}</dd>
          <dt>Запусків</dt><dd>{fmtNum(a.launches)}</dd>
        </dl>
      </>
    ) : <span className="muted small">Немає даних за цим фільтром</span>

  const exportCsv = () => {
    const head = ['Місто', 'Регіон', 'Витрати, ' + cur, 'Продано квитків', 'У реалізації', 'Виручка, ' + cur, 'Витрати подій із продажами, ' + cur, 'Виручка / витрати подій із продажами', 'Реклама на квиток, ' + cur, 'Запусків', 'Подій з продажами']
    const lines = [...cityAgg.values()].sort((a, b) => b.spend - a.spend).map(a => [
      a.label, regionName.get(cityGeo.get(a.key)?.region ?? '') ?? '', a.spend.toFixed(2), a.sold, a.reserved, a.revenue.toFixed(2), a.salesSpend.toFixed(2),
      metricValue(a, 'roas')?.toFixed(2) ?? '', metricValue(a, 'cpt')?.toFixed(2) ?? '', a.launches, a.events,
    ])
    lines.push(['Без привʼязки до міста', '', unplaced.agg.spend.toFixed(2), unplaced.agg.sold, unplaced.agg.reserved, unplaced.agg.revenue.toFixed(2), unplaced.agg.salesSpend.toFixed(2), '', '', unplaced.agg.launches, unplaced.agg.events])
    const esc = (v: unknown) => { const s = String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
    download(`мапа-продажів-${new Date().toISOString().slice(0, 10)}.csv`, '\ufeff' + [head, ...lines].map(r => r.map(esc).join(';')).join('\n'))
  }

  const nFilters = filterCount(f)
  const revenuePending = !ratesLoaded() && filtered.some(p => p.noRate || (p.revenue == null && p.sold))
  // Події, виручку яких не пораховано: немає курсу НБУ для валюти звіту
  const noRate = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const p of filtered) if (p.noRate && p.salesKey) { let s = m.get(p.noRate); if (!s) m.set(p.noRate, (s = new Set())); s.add(p.salesKey) }
    return [...m].map(([c, s]) => `${c} — ${s.size}`).join(', ')
  }, [filtered])

  return (
    <div className="page sales-map">
      <div className="page-head">
        <div>
          <h1>Мапа продажів і реклами</h1>
          <p className="muted">
            Продажі квитків зі звітів Karabas і витрати на рекламу по {pack?.id === 'eu' ? 'містах і країнах Європи' : 'містах і областях України'}. Наведіть на місто чи {pack?.id === 'eu' ? 'країну' : 'область'}, щоб побачити цифри; натисніть місто — його події.
          </p>
        </div>
        <button type="button" className="btn small" onClick={exportCsv} disabled={!cityAgg.size}><Icon name="download" size={15} /> CSV по містах</button>
      </div>

      <section className="card sm-filters" aria-label="Фільтр мапи">
        <div className="sm-row">
          <div className="seg sm-metric" role="group" aria-label="Що показувати на мапі">
            {METRICS.map(m => (
              <button key={m.key} type="button" className={f.metric === m.key ? 'on' : ''} title={m.label} onClick={() => set('metric', m.key)}>{m.short}</button>
            ))}
          </div>
        </div>
        <div className="sm-row filter-bar">
          <label className="select-wrap">
            <Icon name="calendar" size={16} />
            <select value={f.period} onChange={e => set('period', e.target.value)} aria-label="Період подій">
              <option value="">Усі дати подій</option>
              <option value="future">Майбутні події</option>
              <option value="past">Минулі події</option>
              <option value="last30">Останні 30 днів</option>
              <option value="last90">Останні 90 днів</option>
              {opts.years.map(y => <option key={y} value={'y:' + y}>{y} рік</option>)}
              <option value="custom">Свій період…</option>
            </select>
          </label>
          {f.period === 'custom' && (
            <span className="sm-dates">
              <input type="date" value={f.from} onChange={e => set('from', e.target.value)} aria-label="Дата події від" />
              <span className="muted">—</span>
              <input type="date" value={f.to} onChange={e => set('to', e.target.value)} aria-label="Дата події до" />
            </span>
          )}
          <MultiPick label="Регіони" allText={'Усі ' + (pack?.regionsNoun.toLowerCase() ?? 'регіони')} options={opts.regions} value={f.regions} onChange={v => set('regions', v)} icon="filter" />
          <MultiPick label="Міста" allText="Усі міста" options={opts.cities} value={f.cities} onChange={v => set('cities', v)} icon="search" />
          <MultiPick label="Події" allText="Усі події" options={opts.events} value={f.events} onChange={v => set('events', v)} icon="ticket" />
          <label className="sm-search">
            <Icon name="search" size={15} />
            <input type="search" placeholder="Подія, зал, № запуску…" value={f.q} onChange={e => set('q', e.target.value)} aria-label="Пошук події, залу чи номера запуску" />
          </label>
          <button type="button" className={'btn small' + (more ? ' on' : '')} aria-expanded={more} onClick={() => setMore(m => !m)}>
            <Icon name="settings" size={15} /> Ще фільтри{nFilters ? ` · ${nFilters}` : ''}
          </button>
          {nFilters > 0 && <button type="button" className="btn ghost small" onClick={() => setF({ ...EMPTY_FILTER, metric: f.metric })}>Скинути все</button>}
        </div>
        {more && (
          <div className="sm-more">
            <div className="sm-row" role="group" aria-label="Бюджет">
              <span className="sm-lbl">Бюджет</span>
              {BUDGET_CATEGORIES.map(c => {
                const on = f.budget.includes(c.key)
                return (
                  <button key={c.key} type="button" className={'sm-chip' + (on ? ' on' : '')} aria-pressed={on}
                    onClick={() => set('budget', on ? f.budget.filter(x => x !== c.key) : [...f.budget, c.key])}>
                    <i style={{ background: c.color }} />{c.label}
                  </button>
                )
              })}
            </div>
            <div className="sm-row filter-bar">
              <MultiPick label="Тип РК" allText="Усі типи РК" options={opts.types} value={f.types} onChange={v => set('types', v)} />
              <MultiPick label="Статус запуску" allText="Усі статуси запуску" options={opts.statuses} value={f.statuses} onChange={v => set('statuses', v)} icon="check" />
              <MultiPick label="Статус Meta" allText="Усі статуси Meta" options={opts.meta} value={f.meta} onChange={v => set('meta', v)} icon="activity" />
              <MultiPick label="Організатори" allText="Усі організатори" options={opts.organizers} value={f.organizers} onChange={v => set('organizers', v)} icon="users" />
              <label className="sm-check"><input type="checkbox" checked={f.onlySales} onChange={e => set('onlySales', e.target.checked)} /> Лише з продажами</label>
              <label className="sm-check"><input type="checkbox" checked={f.onlySpend} onChange={e => set('onlySpend', e.target.checked)} /> Лише з витратами</label>
            </div>
            <p className="muted small sm-note">
              Період — за датою події (для турів — датою сеансу в місті). Організатор є лише в подіях зі звітом продажів.
              Бюджет — ті самі статті, що на дашборді.
            </p>
          </div>
        )}
      </section>

      <div className="kpis sm-kpis">
        <div className="kpi card"><span className="kpi-label">Витрати на рекламу</span><span className="kpi-value">{fmtMoney(total.spend)}</span><span className="kpi-sub">{fmtNum(total.launches)} запусків · на мапі {fmtMoney(placedTotal.spend)}</span></div>
        <div className="kpi card"><span className="kpi-label">Продано квитків</span><span className="kpi-value">{fmtNum(total.sold)}</span><span className="kpi-sub">{fmtNum(total.events)} подій{total.reserved ? ` · у реалізації ${fmtNum(total.reserved)}` : ''}</span></div>
        <div className="kpi card"><span className="kpi-label">Виручка з квитків</span><span className="kpi-value">{revenuePending ? '…' : fmtMoney(total.revenue)}</span><span className="kpi-sub">середній чек {total.sold > 0 ? fmtMoney(total.revenue / total.sold) : '—'} · реклама на квиток {fmtMetric('cpt', metricValue(total, 'cpt'))}</span>{noRate && ratesLoaded() && <span className="kpi-sub sm-warn" title="Виручку цих подій не враховано в сумі та співвідношенні виручки до витрат: немає курсу НБУ для валюти звіту">Без курсу: {noRate}</span>}</div>
        <div className="kpi card" title={'Виручка зі звітів продажів Karabas, поділена лише на витрати подій, де є продажі. Витрати туру розподілено між містами пропорційно квиткам. Це не ROAS Meta (Meta не знає виручки з каси) і не атрибуція міста.' + (isEU ? '' : ' ROAS Meta за GA4 — у вкладці «Аналітика».')}>
          <span className="kpi-label">Виручка / витрати подій із продажами</span>
          <span className="kpi-value">{revenuePending ? '…' : fmtRoas(metricValue(total, 'roas'))}</span>
          <span className="kpi-sub">база: {fmtMoney(total.salesSpend)} з {fmtMoney(total.spend)} витрат ({total.spend ? fmtNum((total.salesSpend / total.spend) * 100) : 0}%)</span>
          <span className="kpi-sub">виручка / усі витрати: {revenuePending ? '…' : fmtRoas(total.spend ? total.revenue / total.spend : null)}{isEU ? '' : ' · ROAS Meta за GA4 — в «Аналітиці»'}</span>
        </div>
      </div>

      {packError ? (
        <div className="card empty-state"><h2>Не вдалося завантажити мапу</h2><p>{packError}</p></div>
      ) : !pack || loading ? (
        <div className="card sm-loading"><div className="spinner" /></div>
      ) : (
        <div className="sm-grid">
          <section className="card sm-map-card" aria-label="Мапа">
            <div className="card-head">
              <h2 className="section-title">{metric.label}</h2>
              <span className="muted small">{cityAgg.size} міст на мапі</span>
            </div>
            <GeoMap
              pack={pack}
              regionShade={regionShade}
              points={points}
              selectedCity={sel}
              selectedRegions={f.regions}
              onCity={k => setSel(s => (s === k ? null : k))}
              onRegion={id => set('regions', f.regions.includes(id) ? f.regions.filter(x => x !== id) : [...f.regions, id])}
              onBackground={() => setSel(null)}
              cityTip={k => tipBody(cityAgg.get(k), regionName.get(cityGeo.get(k)?.region ?? ''))}
              regionTip={id => tipBody(regionAgg.get(id) ?? { ...emptyAgg(id, regionName.get(id) ?? id) }, 'Натисніть, щоб відфільтрувати')}
              ariaLabel={`Мапа: ${metric.label} по містах`}
            />
            <div className="sm-legend">
              <span className="sm-grad" data-kind={metric.ratio ? 'quality' : 'seq'} aria-hidden="true" />
              <span className="small">
                {metric.ratio
                  ? <>Колір — {metric.short}: <b>{legend.lo}</b> гірше … <b>{legend.hi}</b> краще; розмір кола — витрати</>
                  : <>Розмір кола і відтінок регіону — {metric.label.toLowerCase()}, до <b>{legend.hi}</b> по регіону</>}
              </span>
              <span className="muted small sm-credits">{pack.credits}</span>
            </div>
          </section>

          <aside className="card sm-side" aria-label={sel ? 'Подробиці міста' : 'Рейтинг'}>
            {sel && selAgg ? (
              <>
                <div className="sm-side-head">
                  <button type="button" className="btn ghost small" onClick={() => setSel(null)}><Icon name="arrowLeft" size={15} /> Рейтинг</button>
                </div>
                <h2 className="sm-city">{selAgg.label} <span className="muted small">{regionName.get(cityGeo.get(sel)?.region ?? '')}</span></h2>
                <dl className="sm-facts">
                  <div><dt>Витрати</dt><dd>{fmtMoney(selAgg.spend)}</dd></div>
                  <div><dt>Продано</dt><dd>{selAgg.hasSales ? fmtNum(selAgg.sold) : '—'}</dd></div>
                  <div><dt>Виручка</dt><dd>{selAgg.hasSales ? fmtMoney(selAgg.revenue) : '—'}</dd></div>
                  <div><dt>ROAS</dt><dd>{fmtRoas(metricValue(selAgg, 'roas'))}</dd></div>
                  <div><dt>На квиток</dt><dd>{fmtMetric('cpt', metricValue(selAgg, 'cpt'))}</dd></div>
                  <div><dt>Запусків</dt><dd>{fmtNum(selAgg.launches)}</dd></div>
                </dl>
                <h3 className="sm-sub">Події · {selEvents.length}</h3>
                <ul className="sm-events">
                  {selEvents.map(e => (
                    <li key={e.key}>
                      <div className="sm-ev-top">
                        <strong>{e.name}</strong>
                        <span className="muted small nowrap">{fmtDate(e.date)}</span>
                      </div>
                      {e.venue && <div className="muted small">{e.venue}</div>}
                      <div className="sm-ev-nums small">
                        <span>Витрати <b>{fmtMoney(e.spend)}</b></span>
                        <span>Продано <b>{e.sold != null ? fmtNum(e.sold) : '—'}</b></span>
                        {e.revenue != null && <span>Виручка <b>{fmtMoney(e.revenue)}</b></span>}
                        {e.sold != null && e.spend > 0 && e.revenue != null && <span title="Виручка зі звіту Karabas / витрати на рекламу цієї події">Вир. / витр. <b>{fmtRoas(e.revenue / e.spend)}</b></span>}
                      </div>
                      <div className="sm-ev-links">
                        {e.launches.map(l => (
                          <a key={l.id} href={'#launch/' + l.id} className="sm-launch" title={l.campaign_type ?? ''}>№{launchNo(l)}</a>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <div className="sm-side-head">
                  <div className="seg" role="group" aria-label="Рейтинг">
                    <button type="button" className={side === 'cities' ? 'on' : ''} onClick={() => setSide('cities')}>Міста</button>
                    <button type="button" className={side === 'regions' ? 'on' : ''} onClick={() => setSide('regions')}>{pack.regionsNoun}</button>
                  </div>
                  <span className="muted small">за: {metric.short.toLowerCase()}</span>
                </div>
                {ranking.length === 0 ? (
                  <p className="muted sm-empty">Немає даних за цим фільтром.</p>
                ) : (
                  <ol className="sm-rank">
                    {(showAll ? ranking : ranking.slice(0, 25)).map((a, i) => {
                      const v = metricValue(a, metric.key)
                      return (
                        <li key={a.key}>
                          <button type="button" onClick={() => (side === 'cities' ? setSel(a.key) : set('regions', f.regions.includes(a.key) ? f.regions.filter(x => x !== a.key) : [...f.regions, a.key]))}
                            aria-pressed={side === 'regions' ? f.regions.includes(a.key) : undefined}>
                            <span className="sm-rank-n muted">{i + 1}</span>
                            <span className="sm-rank-name">{a.label}</span>
                            <span className="sm-rank-v">{fmtMetric(metric.key, v)}</span>
                            <span className="sm-bar" aria-hidden="true"><i style={{ width: `${Math.max(1.5, (Math.abs(v ?? 0) / rankMax) * 100)}%` }} /></span>
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                )}
                {ranking.length > 25 && (
                  <button type="button" className="btn ghost small sm-all" onClick={() => setShowAll(s => !s)}>{showAll ? 'Згорнути' : `Показати всі · ${ranking.length}`}</button>
                )}
              </>
            )}
          </aside>
        </div>
      )}

      {pack && unplaced.names.length > 0 && (
        <section className="card sm-unplaced" aria-label="Без привʼязки до міста">
          <div className="card-head">
            <h2 className="section-title">Без привʼязки до міста</h2>
            <span className="muted small">{fmtMoney(unplaced.agg.spend)} · {fmtNum(unplaced.agg.launches)} запусків</span>
          </div>
          <p className="muted small">Тури без звіту продажів, каталоги, загальна реклама та запуски без міста. Їхні витрати є в підсумку вгорі, але не на мапі.</p>
          <ul className="sm-names">
            {unplaced.names.slice(0, 12).map(n => (
              <li key={n.name}><span>{n.name}</span><span className="muted small">{fmtNum(n.launches.size)} зап. · {fmtMoney(n.spend)}</span></li>
            ))}
          </ul>
          {unplaced.unknown.length > 0 && (
            <p className="small sm-unknown">
              <Icon name="alert" size={14} /> Не знайдено на мапі: {unplaced.unknown.slice(0, 15).map(n => n.name).join(', ')}{unplaced.unknown.length > 15 ? ` і ще ${unplaced.unknown.length - 15}` : ''}.
            </p>
          )}
        </section>
      )}
    </div>
  )
}
