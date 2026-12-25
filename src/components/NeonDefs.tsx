/** Спільні SVG-градієнти теми «Неон»: стилі графіків посилаються на них через fill: url(#…). */
export default function NeonDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        <linearGradient id="neon-bar" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#b79cff" />
          <stop offset="100%" stopColor="#7a52d6" />
        </linearGradient>
        <linearGradient id="neon-bar-hi" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d3c2ff" />
          <stop offset="100%" stopColor="#9877e7" />
        </linearGradient>
        <linearGradient id="neon-bar-2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ff6d92" />
          <stop offset="100%" stopColor="#d92258" />
        </linearGradient>
      </defs>
    </svg>
  )
}
