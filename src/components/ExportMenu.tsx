import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'

export type ExportFormat = 'csv' | 'xlsx' | 'pdf'

const OPTIONS: { id: ExportFormat; title: string; ext: string; note: string }[] = [
  { id: 'xlsx', title: 'Excel', ext: '.xlsx', note: 'Оформлена таблиця з підсумками, фільтрами й аркушем «По містах»' },
  { id: 'pdf', title: 'PDF', ext: '.pdf', note: 'Фірмовий звіт для друку чи надсилання керівництву' },
  { id: 'csv', title: 'CSV', ext: '.csv', note: 'Усі поля без оформлення — для Google Таблиць та імпорту' },
]

interface Props {
  busy: ExportFormat | null
  onPick: (f: ExportFormat) => void
  /** Кількість рядків — для типового заголовка меню таблиці запусків */
  count?: number
  /** Власний заголовок меню (замість «Завантажити N рядк.») */
  head?: string
  /** Які формати показати (типово всі три) */
  formats?: ExportFormat[]
  /** Власні пояснення до форматів */
  notes?: Partial<Record<ExportFormat, string>>
  /** Підказка на кнопці */
  title?: string
  /** Підпис на кнопці */
  label?: string
  /** Активні фільтри людською мовою — показуємо перед вибором формату, щоб не завантажити зайве */
  filters?: string[]
}

/** Кнопка «Експорт» з вибором формату. Експортуються лише відфільтровані дані. */
export default function ExportMenu({ count = 0, busy, onPick, head, formats, notes, title, label = 'Експорт', filters }: Props) {
  const [open, setOpen] = useState(false)
  // якщо праворуч від кнопки мало місця ліворуч — відкриваємо меню від лівого краю кнопки
  const [alignLeft, setAlignLeft] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div className="export-menu" ref={ref}>
      <button
        className={'btn' + (busy ? ' is-busy' : '')}
        onClick={() => {
          setAlignLeft((ref.current?.getBoundingClientRect().right ?? 1000) < 360)
          setOpen(v => !v)
        }}
        disabled={!!busy}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title ?? 'Завантажити відфільтровані рядки: Excel, PDF або CSV'}
      >
        <Icon name="download" />
        <span className="hide-sm">{busy ? `Готую ${busy.toUpperCase()}…` : label}</span>
        <span className="show-sm">{label}</span>
        <span className="caret" aria-hidden>▾</span>
      </button>
      {open && <div className="export-scrim" onClick={() => setOpen(false)} aria-hidden />}
      {open && (
        <div className={'export-pop' + (alignLeft ? ' left' : '')} role="menu">
          <div className="export-pop-head">
            <span>{head ?? `Завантажити ${count.toLocaleString('uk-UA')} рядк. за поточними фільтрами`}</span>
            <button className="export-close" onClick={() => setOpen(false)} aria-label="Закрити">×</button>
          </div>
          {filters && (
            <div className={'export-filters' + (filters.length ? '' : ' none')}>
              {filters.length ? <>Фільтри: {filters.join(' · ')}</> : 'Без фільтрів — увесь рік'}
            </div>
          )}
          {OPTIONS.filter(o => !formats || formats.includes(o.id)).map(o => (
            <button key={o.id} role="menuitem" className="export-opt" onClick={() => { setOpen(false); onPick(o.id) }}>
              <span className={'export-badge ' + o.id}>{o.ext}</span>
              <span className="export-txt">
                <b>{o.title}</b>
                <small>{notes?.[o.id] ?? o.note}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
