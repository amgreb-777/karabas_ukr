/** Спільні SVG-градієнти теми «Неон»: стилі графіків посилаються на них через fill: url(#…). */
export default function NeonDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        <linearGradient id="neon-bar" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#5fd8ff" />
          <stop offset="100%" stopColor="#8b5cff" />
        </linearGradient>
        <linearGradient id="neon-bar-hi" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#8af0ff" />
          <stop offset="100%" stopColor="#a77dff" />
        </linearGradient>
        <linearGradient id="neon-bar-2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#5ff2c0" />
          <stop offset="100%" stopColor="#2a9fd6" />
        </linearGradient>
      </defs>
    </svg>
  )
}
