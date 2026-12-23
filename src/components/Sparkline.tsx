import { useId } from 'react'

/** Маленький декоративний графік тренду в KPI-картці. Числа є в самій картці, тому для читачів екрана він прихований. */
export default function Sparkline({ values, kind = 'line' }: { values: number[]; kind?: 'line' | 'bars' }) {
  const id = useId().replace(/:/g, '')
  const v = values.map(n => (Number.isFinite(n) ? n : 0))
  if (v.length < 2 || v.every(n => n === 0)) return null
  const w = 160, h = 40, max = Math.max(...v), min = kind === 'bars' ? 0 : Math.min(...v)
  const y = (n: number) => h - 3 - ((n - min) / (max - min || 1)) * (h - 8)
  if (kind === 'bars') {
    const bw = w / v.length
    return (
      <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {v.map((n, i) => <rect key={i} x={i * bw + bw * 0.25} y={y(n)} width={bw * 0.5} height={Math.max(1, h - 3 - y(n))} rx={1.5} className="spark-bar" />)}
      </svg>
    )
  }
  const pts = v.map((n, i) => [(i / (v.length - 1)) * w, y(n)] as const)
  // згладжена лінія (кубічні Безьє між точками)
  let d = `M${pts[0][0]},${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2
    d += ` C${cx},${y0} ${cx},${y1} ${x1},${y1}`
  }
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`sf${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".35" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L${w},${h} L0,${h} Z`} fill={`url(#sf${id})`} />
      <path d={d} className="spark-line" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
