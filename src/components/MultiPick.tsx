import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from './Icon'

export interface PickOption { value: string; label: string; count?: number }

interface Props {
  label: string
  /** Підпис, коли нічого не вибрано («усі») */
  allText: string
  options: PickOption[]
  value: string[]
  onChange: (v: string[]) => void
  icon?: Parameters<typeof Icon>[0]['name']
  /** Показувати пошук від цієї кількості варіантів */
  searchFrom?: number
}

/** Вибір кількох значень: кнопка з підсумком і випадний список з пошуком і позначками. */
export default function MultiPick({ label, allText, options, value, onChange, icon = 'filter', searchFrom = 8 }: Props) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector<HTMLButtonElement>('.mp-btn')?.focus() } }
    document.addEventListener('pointerdown', out)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc) }
  }, [open])

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? options.filter(o => o.label.toLowerCase().includes(t)) : options
  }, [options, q])

  const sel = new Set(value)
  // Довгі списки (сотні подій) — малюємо перші LIMIT, вибрані завжди зверху; решту знаходить пошук
  const LIMIT = 300
  const visible = useMemo(() => {
    if (shown.length <= LIMIT) return shown
    const chosen = shown.filter(o => sel.has(o.value))
    return [...chosen, ...shown.filter(o => !sel.has(o.value)).slice(0, Math.max(0, LIMIT - chosen.length))]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, value])
  const summary = value.length === 0
    ? allText
    : value.length === 1
      ? options.find(o => o.value === value[0])?.label ?? value[0]
      : `${label}: ${value.length}`
  const toggle = (v: string) => onChange(sel.has(v) ? value.filter(x => x !== v) : [...value, v])

  return (
    <div className={'mp' + (value.length ? ' active' : '')} ref={box}>
      <button type="button" className="mp-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)} title={label}>
        <Icon name={icon} size={15} />
        <span className="mp-sum">{summary}</span>
        <Icon name="arrowDown" size={14} />
      </button>
      {open && (
        <div className="mp-pop" id={id} role="dialog" aria-label={label}>
          {options.length >= searchFrom && (
            <input className="mp-search" placeholder="Пошук…" value={q} onChange={e => setQ(e.target.value)} autoFocus aria-label={'Пошук: ' + label} />
          )}
          <div className="mp-list" role="group" aria-label={label}>
            {visible.map(o => (
              <label key={o.value} className="mp-opt">
                <input type="checkbox" checked={sel.has(o.value)} onChange={() => toggle(o.value)} />
                <span className="mp-lbl">{o.label}</span>
                {o.count != null && <span className="mp-n">{o.count}</span>}
              </label>
            ))}
            {!shown.length && <p className="muted small mp-none">Нічого не знайдено</p>}
            {shown.length > visible.length && <p className="muted small mp-none">Показано {visible.length} з {shown.length} — уточніть пошук</p>}
          </div>
          <div className="mp-foot">
            <button type="button" className="btn ghost small" onClick={() => onChange([])} disabled={!value.length}>Скинути</button>
            {q && shown.length > 0 && (
              <button type="button" className="btn ghost small" onClick={() => onChange([...new Set([...value, ...shown.map(o => o.value)])])}>Вибрати знайдені</button>
            )}
            <button type="button" className="btn small" onClick={() => setOpen(false)}>Готово</button>
          </div>
        </div>
      )}
    </div>
  )
}
