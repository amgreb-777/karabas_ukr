import { useEffect } from 'react'
import { fmtDate, fmtDateTime, fmtNum, launchNo } from '../lib/format'
import { FIELD_LABELS, type LaunchSnap, type SyncReport, type SyncSheet } from '../lib/activity'
import { Icon } from './Icon'
import { sourceLabel } from '../lib/sheets'

const SHOWN = 30

/** Звіт після «Синхронізувати з таблицями»: що прочитано з кожної таблиці, що додано й доповнено. */
export default function SyncReportDialog({ report, onClose, onOpen }: {
  report: SyncReport
  onClose: () => void
  onOpen: (l: LaunchSnap & { id?: number }) => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const added = report.added
  const filled = report.filled
  return (
    <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card spend-report" role="dialog" aria-modal="true" aria-labelledby="sync-report-title">
        <div className="sr-head">
          <div>
            <h2 id="sync-report-title">Синхронізація з таблицями</h2>
            <p className="muted small">{fmtDateTime(report.synced_at)} · нові рядки додано, порожні поля доповнено — ваші правки в застосунку не змінюються</p>
          </div>
          <button className="btn ghost icon-only" onClick={onClose} aria-label="Закрити"><Icon name="close" /></button>
        </div>

        <div className="sy-sheets">
          {report.sheets.map(s => <SheetCard key={s.key} s={s} />)}
        </div>

        {added.length > 0 ? (
          <>
            <h3 className="sr-sub">Нові запуски ({fmtNum(added.length)})</h3>
            <ul className="sr-list">
              {added.slice(0, SHOWN).map(l => (
                <li key={`${l.source}-${l.row_no}`}>
                  <button className="sr-row sr-row-status" onClick={() => onOpen(l)} title="Відкрити запуск">
                    <span className="sr-no">№{launchNo(l)}</span>
                    <Name l={l} />
                    <span className="sr-sum muted small">{sourceLabel(l.source)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {added.length > SHOWN && <p className="muted small sr-more">І ще {fmtNum(added.length - SHOWN)} — повний перелік у «Журналі».</p>}
          </>
        ) : (
          report.sheets.some(s => s.ok) && <p className="sr-empty muted">Нових рядків у таблицях немає — усе вже в застосунку.</p>
        )}

        {filled.length > 0 && (
          <details className="sr-status" open={added.length === 0}>
            <summary>Доповнено порожні поля ({fmtNum(filled.length)})</summary>
            <ul className="sr-list">
              {filled.slice(0, SHOWN).map(l => (
                <li key={l.id}>
                  <button className="sr-row sr-row-status" onClick={() => onOpen(l)} title="Відкрити запуск">
                    <span className="sr-no">№{launchNo(l)}</span>
                    <Name l={l} />
                    <span className="sr-sum muted small">{l.fields.map(f => FIELD_LABELS[f] ?? f).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}

        <div className="sr-foot">
          <span className="muted small"><Icon name="activity" size={14} /> Звіт записано в журнал дій</span>
          <button className="btn primary" onClick={onClose}>Готово</button>
        </div>
      </div>
    </div>
  )
}

function Name({ l }: { l: LaunchSnap }) {
  return (
    <span className="sr-name">
      <b>{l.event_name ?? '—'}</b>
      <span className="muted small">{[l.city, l.event_date ? fmtDate(l.event_date) : null].filter(Boolean).join(' · ')}</span>
    </span>
  )
}

function SheetCard({ s }: { s: SyncSheet }) {
  return (
    <div className={'sy-sheet' + (s.ok ? '' : ' is-err')}>
      <a className="sy-title" href={s.url} target="_blank" rel="noreferrer">
        <Icon name="table" size={15} />{s.label}
      </a>
      {s.ok ? (
        <p className="small">
          додано <b>{fmtNum(s.added)}</b> · доповнено <b>{fmtNum(s.filled)}</b>
          <span className="muted"> · прочитано {fmtNum(s.rows ?? 0)} рядків, останній №{s.key === 'teatr' ? 'Т' : ''}{s.last_row}</span>
          {!!s.duplicates && <span className="muted"> · {fmtNum(s.duplicates)} пропущено як дублі</span>}
        </p>
      ) : s.error === 'немає доступу' ? (
        <p className="small">
          <b>Немає доступу до таблиці.</b> Відкрийте її → «Поділитися» → «Загальний доступ»: <b>«Усі, хто має посилання» — «Читач»</b>, і натисніть синхронізацію ще раз.
        </p>
      ) : (
        <p className="small"><b>Помилка:</b> {s.error}</p>
      )}
    </div>
  )
}
