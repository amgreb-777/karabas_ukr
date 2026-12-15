import { useEffect, useRef, useState } from 'react'
import { fmtNum } from '../lib/format'

export interface Datum {
  key: string
  label: string
  value: number
  hint?: string
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    setW(Math.max(240, ref.current.clientWidth))
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** Стовпчик доступний з клавіатури: Tab — фокус і підказка, Enter/Space — вибір. */
function barA11y(i: number, label: string, selected: boolean, setHover: (i: number | null) => void, select?: () => void) {
  if (!select) return { 'aria-hidden': true as const }
  return {
    className: 'focus-ring',
    tabIndex: 0,
    role: 'button',
    'aria-label': label,
    'aria-pressed': selected,
    onFocus: () => setHover(i),
    onBlur: () => setHover(null),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        select()
      }
    },
  }
}

/** Верх шкали з «круглим» кроком між 4 поділками (1/2/5 × 10ⁿ), щоб підписи не округлювались. */
function niceMax(v: number) {
  if (!(v > 0)) return 1 // і NaN
  const raw = v / 4
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const n = raw / p
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p
  return step * 4
}

/** Друга серія під основними стовпчиками: власна шкала (інша одиниця виміру), спільна вісь днів. */
export interface SecondarySeries {
  label: string
  /** Значення за індексом data; null — даних за цей день немає */
  values: (number | null)[]
  format: (n: number) => string
  /** Коротший підпис над стовпчиком у режимі labels="all" (напр. без «шт») */
  short?: (n: number) => string
  /** Пояснення до значення в підказці, напр. «за 2 дні» */
  notes?: (string | null)[]
  height?: number
}

/** Вертикальна стовпчикова діаграма з підказкою при наведенні.
 *  secondary — окрема смуга під віссю з другою серією (наприклад, квитки за день під витратами). */
/** Які стовпчики підписати. «all»: кожен, якщо найдовший підпис уміщається в ширину стовпчика;
 *  інакше — кожен n-й (і завжди пік), щоб підписи не налазили один на одного. */
function labelSet(vals: (number | null)[], fmt: (n: number) => string, band: number, peak: number, mode: 'peak' | 'all'): Set<number> {
  if (mode === 'peak') return new Set([peak])
  const w = Math.max(0, ...vals.map(v => (v ? fmt(v).length * 6.6 : 0))) + 4
  const every = w <= band ? 1 : Math.ceil(w / band)
  const out = new Set<number>()
  if (every > 1 && vals[peak]) out.add(peak)
  vals.forEach((v, i) => { if (v && i % every === 0 && (every === 1 || Math.abs(i - peak) >= every)) out.add(i) })
  return out
}

export function ColumnChart({
  data: rawData,
  height = 240,
  format = (n: number) => String(n),
  highlightKey,
  onSelect,
  ariaLabel,
  emptyText = 'Немає даних за цей період',
  secondary,
  labels = 'peak',
  labelFormat,
}: {
  data: Datum[]
  height?: number
  format?: (n: number) => string
  highlightKey?: string | null
  onSelect?: (key: string) => void
  ariaLabel: string
  emptyText?: string
  secondary?: SecondarySeries
  /** Підписи значень: лише пік (за замовчуванням) або кожен стовпчик, якщо підписи вміщаються */
  labels?: 'peak' | 'all'
  /** Формат підписів над стовпчиками (за замовчуванням — як осі) */
  labelFormat?: (n: number) => string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const data = rawData.map(d => (Number.isFinite(d.value) ? d : { ...d, value: 0 }))
  const sec = secondary && secondary.values.some(v => v != null) ? secondary : null
  const secH = sec ? sec.height ?? 92 : 0
  const total = height + secH
  const hasMain = data.some(d => d.value)
  const max0 = niceMax(Math.max(0, ...data.map(d => d.value)))
  const tickFmt = (v: number) => (max0 >= 10000 && v > 0 ? format(v / 1000) + 'k' : format(v))
  const longest = Math.max(...[0, 0.25, 0.5, 0.75, 1].map(t => tickFmt(t * max0).length))
  const pad = { top: 16, right: 8, bottom: 28, left: 14 + longest * 6.6 }
  const iw = width - pad.left - pad.right
  const ih = height - pad.top - pad.bottom
  const max = max0
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => t * max)
  const band = iw / Math.max(1, data.length)
  const barW = Math.max(4, Math.min(44, band * 0.62))
  const y = (v: number) => pad.top + ih - (v / max) * ih
  const labelEvery = band < 40 ? Math.ceil(40 / band) : 1
  const peak = data.reduce((m, d, i) => (d.value > (data[m]?.value ?? -1) ? i : m), 0)
  // друга смуга: від height+18 (підпис) до total-6 (вісь)
  // з підписами на кожному стовпчику — більший відступ, щоб підпис найвищого не налазив на назву смуги
  const sTop = height + (labels === 'all' ? 30 : 22)
  const sBase = total - 6
  const sMax = sec ? niceMax(Math.max(0, ...sec.values.map(v => v ?? 0))) : 1
  const sy = (v: number) => sBase - (Math.max(0, v) / sMax) * (sBase - sTop)
  const sPeak = sec ? sec.values.reduce<number>((m, v, i) => ((v ?? -1) > (sec.values[m] ?? -1) ? i : m), 0) : -1
  const lf = labelFormat ?? format
  const sf = sec ? (labels === 'all' && sec.short ? sec.short : sec.format) : format
  const mainLabels = labelSet(data.map(d => d.value), lf, band, peak, labels)
  const secLabels = sec ? labelSet(sec.values, sf, band, sPeak, labels) : new Set<number>()

  return (
    <div className="chart" ref={ref} style={{ height: total }}>
      {width > 0 && !hasMain && !sec && <div className="chart-empty">{emptyText}</div>}
      {width > 0 && (hasMain || sec) && <svg width={width} height={total} role="group" aria-label={ariaLabel}>
        {!hasMain && <text x={pad.left + iw / 2} y={pad.top + ih / 2} textAnchor="middle" className="tick">{emptyText}</text>}
        {sec && (
          <g className="sec">
            <text x={pad.left} y={height + 12} className="sec-label">{sec.label}</text>
            <line x1={pad.left} x2={width - pad.right} y1={sBase} y2={sBase} className="axis" />
            {sec.values.map((v, i) => {
              if (v == null) return <circle key={i} cx={pad.left + band * i + band / 2} cy={sBase} r={1.5} className="sec-none" />
              const x = pad.left + band * i + (band - barW) / 2
              const top = sy(v)
              const h = Math.max(0, sBase - top)
              const r = Math.min(4, h, barW / 2)
              const path = h > 0 ? `M${x},${sBase} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${sBase} Z` : ''
              return path ? <path key={i} d={path} className={'bar2' + (hover === i ? ' hover' : '')} /> : null
            })}
            {/* підписи окремим шаром поверх усіх стовпчиків, щоб сусідній вищий стовпчик їх не закривав */}
            {sec.values.map((v, i) => (v != null && v > 0 && (secLabels.has(i) || hover === i)
              ? <text key={'l' + i} x={pad.left + band * i + band / 2} y={sy(v) - 4} textAnchor="middle" className={'bar-label' + (labels === 'all' ? ' halo' : '')}>{sf(v)}</text>
              : null))}
          </g>
        )}
        {ticks.map((t, ti) => (
          <g key={ti}>
            <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis' : 'grid'} />
            <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tick">{tickFmt(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.left + band * i + (band - barW) / 2
          const top = y(d.value)
          const h = Math.max(0, pad.top + ih - top)
          const r = Math.min(4, h, barW / 2)
          const dim = highlightKey && highlightKey !== d.key
          const path = h > 0
            ? `M${x},${pad.top + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${pad.top + ih} Z`
            : ''
          return (
            <g key={d.key}>
              {path && <path d={path} className={'bar' + (hover === i ? ' hover' : '') + (dim ? ' dim' : '')} />}
              {i % labelEvery === 0 && (
                <text x={pad.left + band * i + band / 2} y={height - 8} textAnchor="middle" className="tick">{d.label}</text>
              )}
              <rect
                x={pad.left + band * i}
                y={pad.top}
                width={band}
                height={sec ? total - pad.top : ih}
                fill="transparent"
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => onSelect?.(d.key)}
                {...barA11y(i, `${d.hint ?? d.label}: ${format(d.value)}`, highlightKey === d.key, setHover, onSelect && (() => onSelect(d.key)))}
              />
            </g>
          )
        })}
        {data.map((d, i) => (d.value > 0 && (mainLabels.has(i) || hover === i)
          ? <text key={'l' + d.key} x={pad.left + band * i + band / 2} y={y(d.value) - 6} textAnchor="middle" className={'bar-label' + (labels === 'all' ? ' halo' : '')}>{lf(d.value)}</text>
          : null))}
      </svg>}
      {hover !== null && data[hover] && (
        <div
          className="tooltip"
          style={{
            left: Math.min(width - 150, Math.max(0, pad.left + band * hover + band / 2 - 75)),
            top: Math.max(0, y(data[hover].value) - 64),
          }}
        >
          <div className="tt-title">{data[hover].hint ?? data[hover].label}</div>
          <div className="tt-value">{lf(data[hover].value)}</div>
          {sec && (
            <div className="tt-sec">
              {sec.label}: <b>{sec.values[hover] != null ? sec.format(sec.values[hover]!) : 'немає даних'}</b>
              {sec.notes?.[hover] && <span> · {sec.notes[hover]}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface StackSeries {
  key: string
  label: string
  color: string // CSS-колір, напр. var(--cat-org)
}

export interface StackDatum {
  key: string
  label: string
  hint?: string
  values: Record<string, number>
  total?: number // точна сума (сегменти можуть бути округлені окремо)
}

/** Нечислові значення (NaN — напр., курсів валют ще немає) малюються як 0, щоб шкала не ламалась. */
function cleanStack(d: StackDatum): StackDatum {
  const bad = Object.values(d.values).some(v => !Number.isFinite(v)) || (d.total != null && !Number.isFinite(d.total))
  if (!bad) return d
  const values = Object.fromEntries(Object.entries(d.values).map(([k, v]) => [k, Number.isFinite(v) ? v : 0]))
  return { ...d, values, total: d.total != null && Number.isFinite(d.total) ? d.total : undefined }
}

/** Стовпчики з накопиченням (кілька серій в одному стовпчику) + легенда і підказка з розкладом.
 *  compare — другий період (вирівняний за індексом з data): напівпрозорий стовпчик поруч з основним.
 *  grouped — серії не складаються, а стоять поруч (порівняння серій між собою); compare тоді не малюється. */
export function StackedColumnChart({
  data: rawData,
  series,
  height = 260,
  format = (n: number) => String(n),
  highlightKey,
  onSelect,
  ariaLabel,
  emptyText = 'Немає даних за цей період',
  legend = true,
  tickFormat,
  compare: rawCompare,
  compareLabel,
  grouped = false,
}: {
  grouped?: boolean
  data: StackDatum[]
  series: StackSeries[]
  legend?: boolean // false — для дрібних графіків під спільною легендою
  tickFormat?: (n: number) => string // підписи осі Y (за замовчуванням — format, тисячі як «k»)
  compare?: (StackDatum | null)[] | null
  compareLabel?: string
  height?: number
  format?: (n: number) => string
  highlightKey?: string | null
  onSelect?: (key: string) => void
  ariaLabel: string
  emptyText?: string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const data = rawData.map(cleanStack)
  const compare = rawCompare?.map(d => (d ? cleanStack(d) : d))
  const sumOf = (d: StackDatum | null | undefined) => (d ? series.reduce((s, sr) => s + (d.values[sr.key] ?? 0), 0) : 0)
  const totals = data.map(sumOf)
  const cTotals = data.map((_, i) => sumOf(compare?.[i]))
  const hasCompare = !grouped && !!compare && cTotals.some(t => t > 0)
  // Найвищий стовпчик у смузі: сума серій або (grouped) найбільша окрема серія
  const tops = grouped ? data.map(d => Math.max(0, ...series.map(sr => d.values[sr.key] ?? 0))) : totals
  const max0 = niceMax(Math.max(0, ...tops, ...(hasCompare ? cTotals : [])))
  const tickFmt = tickFormat ?? ((v: number) => (max0 >= 10000 && v > 0 ? format(v / 1000) + 'k' : format(v)))
  const longest = Math.max(...[0, 0.25, 0.5, 0.75, 1].map(t => tickFmt(t * max0).length))
  const pad = { top: 16, right: 8, bottom: 28, left: 14 + longest * 6.6 }
  const iw = width - pad.left - pad.right
  const ih = height - pad.top - pad.bottom
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => t * max0)
  const band = iw / Math.max(1, data.length)
  // З порівнянням — два стовпчики в смузі: основний ліворуч, порівняння праворуч (зазор 2px)
  const barW = hasCompare ? Math.max(3, Math.min(26, band * 0.4)) : Math.max(4, Math.min(44, band * 0.62))
  const y = (v: number) => pad.top + ih - (v / max0) * ih
  const labelEvery = band < 40 ? Math.ceil(40 / band) : 1
  const GAP = 2 // зазор кольору фону між сегментами
  const used = series.filter(sr => data.some(d => (d.values[sr.key] ?? 0) > 0) || (compare ?? []).some(d => (d?.values[sr.key] ?? 0) > 0))
  const peak = tops.reduce((m, t, i) => (t > tops[m] ? i : m), 0)
  const n = Math.max(1, used.length)
  const gW = Math.max(3, Math.min(24, (band * 0.8 - (n - 1) * GAP) / n)) // ширина стовпчика серії в режимі grouped
  const totalOf = (i: number) => data[i].total ?? totals[i]
  const cTotalOf = (i: number) => compare?.[i]?.total ?? cTotals[i]

  const column = (v: number, x: number, w: number, color: string, key: string) => {
    const top = y(v)
    const h = pad.top + ih - top
    if (h <= 0.5) return null
    const r = Math.min(4, h, w / 2)
    const path = `M${x},${pad.top + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${pad.top + ih} Z`
    return <path key={key} d={path} style={{ fill: color }} />
  }
  const groupX = (mid: number, j: number) => mid - (n * gW + (n - 1) * GAP) / 2 + j * (gW + GAP)

  const stack = (d: StackDatum, x: number) => {
    const segs = used.map(sr => ({ sr, v: d.values[sr.key] ?? 0 })).filter(s => s.v > 0)
    let acc = 0
    return segs.map((s, j) => {
      const y0 = y(acc)
      acc += s.v
      const y1 = y(acc)
      const isTop = j === segs.length - 1
      const bottom = j === 0 ? y0 : y0 - GAP / 2
      const top = isTop ? y1 : y1 + GAP / 2
      const h = bottom - top
      if (h <= 0.5) return null
      const r = isTop ? Math.min(4, h, barW / 2) : 0
      const path = r
        ? `M${x},${bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${bottom} Z`
        : `M${x},${bottom} V${top} H${x + barW} V${bottom} Z`
      return <path key={s.sr.key} d={path} style={{ fill: s.sr.color }} />
    })
  }
  const rows = (d: StackDatum) =>
    // Стопка — зверху вниз, як на графіку; поруч — зліва направо
    (grouped ? used : [...used].reverse()).filter(sr => (d.values[sr.key] ?? 0) > 0).map(sr => (
      <li key={sr.key}><i className="tt-sw" style={{ background: sr.color }} /><span>{sr.label}</span><span>{format(d.values[sr.key] ?? 0)}</span></li>
    ))
  const delta = (a: number, b: number) => (b ? `${a >= b ? '+' : '−'}${Math.abs(Math.round(((a - b) / b) * 100))}%` : '')

  return (
    <>
      {legend && used.length > 0 && (
        <ul className="chart-legend">
          {used.map(sr => <li key={sr.key}><i style={{ background: sr.color }} />{sr.label}</li>)}
          {hasCompare && compareLabel && <li className="lg-compare"><i />{compareLabel} — напівпрозорі</li>}
        </ul>
      )}
      <div className="chart" ref={ref} style={{ height }}>
        {width > 0 && totals.every(t => !t) && !hasCompare && <div className="chart-empty">{emptyText}</div>}
        {width > 0 && (totals.some(t => t) || hasCompare) && (
          <svg width={width} height={height} role="group" aria-label={ariaLabel}>
            {ticks.map((t, ti) => (
              <g key={ti}>
                <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis' : 'grid'} />
                <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tick">{tickFmt(t)}</text>
              </g>
            ))}
            {data.map((d, i) => {
              const mid = pad.left + band * i + band / 2
              const x = hasCompare ? mid - barW - 1 : mid - barW / 2
              const dim = highlightKey && highlightKey !== d.key
              const c = hasCompare ? compare?.[i] : null
              return (
                <g key={d.key} className={dim ? 'seg-dim' : hover === i ? 'seg-hover' : undefined}>
                  {c && <g className="seg-compare">{stack(c, mid + 1)}</g>}
                  {grouped ? used.map((sr, j) => column(d.values[sr.key] ?? 0, groupX(mid, j), gW, sr.color, sr.key)) : stack(d, x)}
                  {i === peak && hover === null && tops[i] > 0 && (() => {
                    if (!grouped) return <text x={x + barW / 2} y={y(totals[i]) - 6} textAnchor="middle" className="bar-label">{format(totalOf(i))}</text>
                    const j = used.reduce((m, sr, k) => ((d.values[sr.key] ?? 0) > (d.values[used[m].key] ?? 0) ? k : m), 0)
                    return <text x={groupX(mid, j) + gW / 2} y={y(tops[i]) - 6} textAnchor="middle" className="bar-label">{format(d.values[used[j].key] ?? 0)}</text>
                  })()}
                  {i % labelEvery === 0 && (
                    <text x={mid} y={height - 8} textAnchor="middle" className="tick">{d.label}</text>
                  )}
                  <rect
                    x={pad.left + band * i}
                    y={pad.top}
                    width={band}
                    height={ih}
                    fill="transparent"
                    style={{ cursor: onSelect ? 'pointer' : 'default' }}
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(null)}
                    onClick={() => onSelect?.(d.key)}
                    {...barA11y(i, `${d.hint ?? d.label}: ${format(totalOf(i))}`, highlightKey === d.key, setHover, onSelect && (() => onSelect(d.key)))}
                  />
                </g>
              )
            })}
          </svg>
        )}
        {hover !== null && data[hover] && (totals[hover] > 0 || (hasCompare && cTotals[hover] > 0)) && (() => {
          const c = hasCompare ? compare?.[hover] : null
          const tall = c && cTotals[hover] > 0 ? 120 : 0
          return (
            <div
              className="tooltip wide"
              style={{
                left: Math.min(width - 230, Math.max(0, pad.left + band * hover + band / 2 - 115)),
                top: Math.max(0, Math.min(height - 150 - tall, y(Math.max(tops[hover], hasCompare ? cTotals[hover] : 0)) - 150 - tall)),
              }}
            >
              <div className="tt-title">{data[hover].hint ?? data[hover].label}</div>
              <ul className="tt-rows">
                {rows(data[hover])}
                {used.length > 1 && <li className="tt-total"><i /><span>Разом</span><span>{format(totalOf(hover))}</span></li>}
              </ul>
              {grouped && used.length === 2 && (() => {
                const [a, b] = used.map(sr => data[hover].values[sr.key] ?? 0)
                return a && b ? <div className="tt-delta">{used[0].label.split(' · ')[0]} {a >= b ? 'більше' : 'менше'} на {Math.abs(Math.round(((a - b) / b) * 100))}%</div> : null
              })()}
              {c && cTotals[hover] > 0 && (
                <div className="tt-compare">
                  <div className="tt-title">{c.hint ?? c.label}</div>
                  <ul className="tt-rows">
                    {rows(c)}
                    <li className="tt-total"><i /><span>Разом</span><span>{format(cTotalOf(hover))}</span></li>
                  </ul>
                  {totals[hover] > 0 && <div className="tt-delta">{delta(totalOf(hover), cTotalOf(hover))} до порівняння</div>}
                </div>
              )}
            </div>
          )
        })()}
      </div>
    </>
  )
}

/** Горизонтальний рейтинг з підписами — читається і на телефоні. */
export function BarList({
  data,
  format = (n: number) => String(n),
  onSelect,
  activeKey,
}: {
  data: Datum[]
  format?: (n: number) => string
  onSelect?: (key: string) => void
  activeKey?: string | null
}) {
  const max = Math.max(1, ...data.map(d => (Number.isFinite(d.value) ? d.value : 0)))
  return (
    <ul className="barlist">
      {data.map(d => (
        <li key={d.key}>
          <button
            type="button"
            className={'barlist-row' + (activeKey === d.key ? ' active' : '') + (activeKey && activeKey !== d.key ? ' dim' : '')}
            onClick={() => onSelect?.(d.key)}
            title={`${d.label}: ${format(d.value)}${d.hint ? ' · ' + d.hint : ''}`}
          >
            <span className="barlist-label">{d.label}</span>
            <span className="barlist-track"><span className="barlist-fill" style={{ width: `${(d.value / max) * 100}%` }} /></span>
            <span className="barlist-value">{format(d.value)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Сегментована шкала-частка (наприклад, «звіт здано» з усіх запущених). */
export function Meter({ value, total, label }: { value: number; total: number; label: string }) {
  const pct = total ? Math.round((value / total) * 100) : 0
  return (
    <div className="meter">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{pct}%</span>
      <div className="meter-track" role="meter" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value} aria-label={label}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="kpi-sub">{fmtNum(value)} з {fmtNum(total)}</span>
    </div>
  )
}
