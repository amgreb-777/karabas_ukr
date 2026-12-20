import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { GeoPack } from '../lib/geo/pack'
import { Icon } from './Icon'

export interface MapPoint {
  key: string
  label: string
  x: number
  y: number
  /** Розмір кола: 0..1 (частка від найбільшого) */
  size: number
  /** Колір кола (CSS); за замовчуванням — акцентний */
  color?: string
  /** Підпис значення під назвою міста */
  valueText?: string
}

interface Props {
  pack: GeoPack
  /** Відтінок регіону 0..1; null — немає даних */
  regionShade: Map<string, number | null>
  points: MapPoint[]
  selectedCity: string | null
  selectedRegions: string[]
  onCity: (key: string) => void
  onRegion: (id: string) => void
  onBackground: () => void
  cityTip: (key: string) => ReactNode
  regionTip: (id: string) => ReactNode
  ariaLabel: string
}

type View = { s: number; x: number; y: number }
const MIN_S = 1
const MAX_S = 14
const R_MIN = 3.5
const R_MAX = 18

/** Інтерактивна SVG-мапа: наближення колесом/кнопками/двома пальцями, перетягування, підказки, вибір міста й регіону. */
export default function GeoMap(p: Props) {
  const [vx, vy, vw, vh] = p.pack.viewBox
  const svg = useRef<SVGSVGElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [tip, setTip] = useState<{ kind: 'city' | 'region'; key: string; x: number; y: number } | null>(null)
  const drag = useRef<{ pts: Map<number, { x: number; y: number }>; moved: boolean; start: View; startPts: { x: number; y: number }[] } | null>(null)
  const suppressClick = useRef(false)

  /** Точка екрана → координати мапи (до трансформації наближення). */
  const toMap = (cx: number, cy: number) => {
    const m = svg.current?.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const pt = new DOMPoint(cx, cy).matrixTransform(m.inverse())
    return { x: pt.x, y: pt.y }
  }

  /** Масштаб у межах; мапа не відʼїжджає: її центр поля зору лишається над країною. */
  const clamp = (v: View): View => {
    const s = Math.min(MAX_S, Math.max(MIN_S, v.s))
    if (s === 1) return { s, x: 0, y: 0 }
    const cx = vx + vw / 2, cy = vy + vh / 2
    return {
      s,
      x: Math.min(cx - vx * s, Math.max(cx - (vx + vw) * s, v.x)),
      y: Math.min(cy - vy * s, Math.max(cy - (vy + vh) * s, v.y)),
    }
  }

  const zoomAt = (factor: number, at?: { x: number; y: number }) => {
    setView(v => {
      const c = at ?? { x: vx + vw / 2, y: vy + vh / 2 }
      const s = Math.min(MAX_S, Math.max(MIN_S, v.s * factor))
      const k = s / v.s
      return clamp({ s, x: c.x - (c.x - v.x) * k, y: c.y - (c.y - v.y) * k })
    })
  }

  // Колесо миші: наближення до курсора (нативний обробник, щоб не прокручувати сторінку)
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const at = toMap(e.clientX, e.clientY)
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), at)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vx, vy, vw, vh])

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    const d = drag.current ?? { pts: new Map(), moved: false, start: viewRef.current, startPts: [] }
    d.pts.set(e.pointerId, toMap(e.clientX, e.clientY))
    d.start = viewRef.current
    d.startPts = [...d.pts.values()]
    if (d.pts.size === 1) d.moved = false
    drag.current = d
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !d.pts.has(e.pointerId)) return
    const cur = toMap(e.clientX, e.clientY)
    d.pts.set(e.pointerId, cur)
    const pts = [...d.pts.values()]
    if (pts.length === 1 && d.startPts.length === 1) {
      const dx = cur.x - d.startPts[0].x, dy = cur.y - d.startPts[0].y
      if (!d.moved && Math.hypot(dx, dy) * (svg.current ? svg.current.clientWidth / vw : 1) < 4) return
      if (!d.moved) { d.moved = true; svg.current?.setPointerCapture(e.pointerId); setTip(null) }
      setView(clamp({ ...d.start, x: d.start.x + dx, y: d.start.y + dy }))
    } else if (pts.length >= 2 && d.startPts.length >= 2) {
      d.moved = true
      setTip(null)
      const [a0, b0] = d.startPts, [a1, b1] = pts
      const dist0 = Math.hypot(a0.x - b0.x, a0.y - b0.y) || 1
      const dist1 = Math.hypot(a1.x - b1.x, a1.y - b1.y)
      const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 }
      const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 }
      const st = d.start
      const s = Math.min(MAX_S, Math.max(MIN_S, (st.s * dist1) / dist0))
      const k = s / st.s
      setView(clamp({ s, x: m1.x - (m0.x - st.x) * k, y: m1.y - (m0.y - st.y) * k }))
    }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    d.pts.delete(e.pointerId)
    if (d.moved) suppressClick.current = true
    if (d.pts.size === 0) drag.current = null
    else { d.start = viewRef.current; d.startPts = [...d.pts.values()] }
  }
  const clickGuard = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    if (suppressClick.current) { suppressClick.current = false; return }
    fn()
  }

  const showTip = (kind: 'city' | 'region', key: string, e: React.PointerEvent | React.FocusEvent) => {
    if (drag.current?.moved) return
    const box = wrap.current?.getBoundingClientRect()
    if (!box) return
    let cx: number, cy: number
    if ('clientX' in e) { cx = e.clientX; cy = e.clientY }
    else { const r = (e.target as Element).getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top }
    setTip({ kind, key, x: cx - box.left, y: cy - box.top })
  }

  // Підказка не виходить за край мапи
  const tipEl = useRef<HTMLDivElement>(null)
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!tip || !tipEl.current || !wrap.current) { setTipPos(null); return }
    const w = tipEl.current.offsetWidth, h = tipEl.current.offsetHeight
    const W = wrap.current.clientWidth
    let left = tip.x + 14, top = tip.y - h - 10
    if (left + w > W - 6) left = tip.x - w - 14
    if (left < 6) left = 6
    if (top < 6) top = tip.y + 16
    setTipPos({ left, top })
  }, [tip])

  const { s } = view
  const pts = useMemo(() => [...p.points].sort((a, b) => b.size - a.size), [p.points])
  // Підписи: найбільші міста; що ближче мапа — то більше підписів
  const labelCount = s < 1.6 ? 10 : s < 3 ? 24 : s < 6 ? 60 : 400
  const labeled = useMemo(() => {
    const out = new Set<string>()
    const placed: { x: number; y: number; w: number }[] = []
    for (const pt of pts) {
      if (out.size >= labelCount) break
      const w = (pt.label.length * 6.2) / s
      const hit = placed.some(q => Math.abs(q.x - pt.x) < (q.w + w) / 2 && Math.abs(q.y - pt.y) < 15 / s)
      if (hit) continue
      placed.push({ x: pt.x, y: pt.y, w })
      out.add(pt.key)
    }
    if (p.selectedCity) out.add(p.selectedCity)
    return out
  }, [pts, labelCount, s, p.selectedCity])

  // Поки курси НБУ не завантажені, суми можуть бути NaN — коло мінімального розміру
  const radius = (size: number) => (R_MIN + Math.sqrt(Number.isFinite(size) ? Math.max(0, size) : 0) * (R_MAX - R_MIN)) / s

  return (
    <div className="geo-map" ref={wrap}>
      <svg
        ref={svg}
        className="geo-svg"
        viewBox={`${vx} ${vy} ${vw} ${vh}`}
        role="group"
        aria-label={p.ariaLabel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setTip(null)}
        onClick={clickGuard(p.onBackground)}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${s})`}>
          {p.pack.regions.map(r => {
            const v = p.regionShade.get(r.id)
            const sel = p.selectedRegions.includes(r.id)
            return (
              <path
                key={r.id}
                d={r.d}
                className={'geo-region' + (sel ? ' sel' : '') + (v == null ? ' empty' : '')}
                style={v != null ? { fill: `color-mix(in srgb, var(--map-hi) ${Math.round(10 + v * 75)}%, var(--map-lo))` } : undefined}
                strokeWidth={(sel ? 2 : 0.8) / s}
                onPointerMove={e => showTip('region', r.id, e)}
                onClick={clickGuard(() => p.onRegion(r.id))}
              />
            )
          })}
          {pts.map(pt => {
            const sel = p.selectedCity === pt.key
            const r = radius(pt.size)
            return (
              <g
                key={pt.key}
                className={'geo-city' + (sel ? ' sel' : '')}
                tabIndex={0}
                role="button"
                aria-label={pt.label + (pt.valueText ? ': ' + pt.valueText : '')}
                aria-pressed={sel}
                onPointerMove={e => { e.stopPropagation(); showTip('city', pt.key, e) }}
                onFocus={e => showTip('city', pt.key, e)}
                onBlur={() => setTip(null)}
                onClick={clickGuard(() => p.onCity(pt.key))}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onCity(pt.key) } }}
              >
                {/* Невидима ширша зона натискання для маленьких кіл */}
                <circle cx={pt.x} cy={pt.y} r={Math.max(r, 9 / s)} className="geo-hit" />
                <circle cx={pt.x} cy={pt.y} r={r} style={pt.color ? { fill: pt.color } : undefined} strokeWidth={(sel ? 2.5 : 1.5) / s} />
              </g>
            )
          })}
          {pts.filter(pt => labeled.has(pt.key)).map(pt => (
            <text key={pt.key} x={pt.x} y={pt.y - radius(pt.size) - 4 / s} className="geo-label" fontSize={11.5 / s} strokeWidth={3 / s} aria-hidden="true">
              {pt.label}
            </text>
          ))}
        </g>
      </svg>
      <div className="geo-zoom" role="group" aria-label="Масштаб мапи">
        <button type="button" className="btn icon-only small" aria-label="Наблизити" title="Наблизити" onClick={() => zoomAt(1.6)}><Icon name="plus" size={16} /></button>
        <button type="button" className="btn icon-only small" aria-label="Віддалити" title="Віддалити" onClick={() => zoomAt(1 / 1.6)} disabled={s <= MIN_S}><span aria-hidden="true" className="geo-minus" /></button>
        <button type="button" className="btn icon-only small" aria-label="Уся мапа" title="Уся мапа" onClick={() => setView({ s: 1, x: 0, y: 0 })} disabled={s <= MIN_S}><Icon name="refresh" size={15} /></button>
      </div>
      {tip && (
        <div ref={tipEl} className="geo-tip" style={tipPos ? { left: tipPos.left, top: tipPos.top } : { left: -9999, top: 0 }} role="tooltip">
          {tip.kind === 'city' ? p.cityTip(tip.key) : p.regionTip(tip.key)}
        </div>
      )}
    </div>
  )
}
