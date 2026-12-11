import { useEffect, useMemo, useState } from 'react'
import type { Launch, LaunchDraft } from '../types'
import { fmtDate, fmtNum, launchNo, todayISO } from '../lib/format'
import { fmtPay, fmtPayNative, invoicesOf, payAmount, payState, paySums, type Invoice, type PaymentsConfig } from '../lib/payments'
import { Icon } from './Icon'

type Tab = 'due' | 'invoices'

/** Вікно оплат: вибрати неоплачені запуски → виставити рахунок; рахунки → позначити оплаченими. */
export default function PaymentsDialog({ rows, cfg, canEdit, scope, onClose, onOpen, updateMany }: {
  rows: Launch[]
  cfg: PaymentsConfig
  canEdit: boolean
  /** Опис вибірки: «усі запуски 2026» або активні фільтри */
  scope: string
  onClose: () => void
  onOpen: (id: number) => void
  updateMany: (ids: number[], patch: LaunchDraft) => Promise<void>
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const due = useMemo(() => rows.filter(r => payState(r) === 'unpaid')
    .sort((a, b) => (a.start_date ?? a.first_impression_date ?? '').localeCompare(b.start_date ?? b.first_impression_date ?? '') || a.row_no - b.row_no), [rows])
  const invoices = useMemo(() => invoicesOf(rows, cfg), [rows, cfg])
  const sums = useMemo(() => paySums(rows, cfg), [rows, cfg])
  const [tab, setTab] = useState<Tab>(due.length || !invoices.length ? 'due' : 'invoices')
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [label, setLabel] = useState('')
  const [invDate, setInvDate] = useState(todayISO())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  // Вибрані, яких уже немає серед неоплачених (змінив колега) — прибираємо
  useEffect(() => {
    setSel(prev => {
      const ids = new Set(due.map(r => r.id))
      const next = new Set([...prev].filter(id => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [due])

  const picked = due.filter(r => sel.has(r.id))
  const pickedSum = picked.reduce((s, r) => s + payAmount(r, cfg), 0)
  const all = due.length > 0 && picked.length === due.length
  const toggle = (id: number) => setSel(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })

  async function run(f: () => Promise<void>, msg: string) {
    setBusy(true)
    setErr(null)
    setOk(null)
    try {
      await f()
      setOk(msg)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const invoice = (paidNow: boolean) => run(async () => {
    const ids = picked.map(r => r.id)
    const lbl = label.trim() || `Рахунок від ${fmtDate(invDate)}`
    await updateMany(ids, paidNow
      ? { pay_status: 'paid', pay_invoice: label.trim() || null, pay_invoiced_at: label.trim() ? invDate : null, pay_paid_at: invDate }
      : { pay_status: 'invoiced', pay_invoice: lbl, pay_invoiced_at: invDate, pay_paid_at: null })
    setSel(new Set())
    setLabel('')
    if (!paidNow) setTab('invoices')
  }, paidNow
    ? `Позначено оплаченими: ${picked.length} запуск. на ${fmtPay(pickedSum, cfg)}`
    : `Рахунок «${label.trim() || `Рахунок від ${fmtDate(invDate)}`}» виставлено: ${picked.length} запуск. на ${fmtPay(pickedSum, cfg)}`)

  return (
    <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="card pay-dialog" role="dialog" aria-modal="true" aria-labelledby="pay-title">
        <div className="sr-head">
          <div>
            <h2 id="pay-title">Оплата за запуски</h2>
            <p className="muted small">{scope}{cfg.rate != null ? ` · ставка за замовчуванням ${fmtPayNative(cfg.rate, cfg)}` : ' · ставку за замовчуванням не задано (Налаштування)'}</p>
          </div>
          <button className="btn ghost icon-only" onClick={onClose} aria-label="Закрити"><Icon name="close" /></button>
        </div>

        <div className="sr-stats">
          <div><span>Не оплачено</span><b>{fmtPay(sums.unpaid.sum, cfg)}</b><small>{fmtNum(sums.unpaid.n)} запусків без рахунку</small></div>
          <div><span>Рахунок виставлено</span><b>{fmtPay(sums.invoiced.sum, cfg)}</b><small>{fmtNum(sums.invoiced.n)} запусків чекають оплати</small></div>
          <div><span>Разом до оплати</span><b>{fmtPay(sums.unpaid.sum + sums.invoiced.sum, cfg)}</b><small>{fmtNum(sums.unpaid.n + sums.invoiced.n)} запусків</small></div>
          <div><span>Оплачено</span><b>{fmtPay(sums.paid.sum, cfg)}</b><small>{fmtNum(sums.paid.n)} запусків</small></div>
        </div>
        {sums.noRate > 0 && <p className="notice warn small">У {fmtNum(sums.noRate)} запусків ставка не задана — вони рахуються як 0. Задайте ставку за замовчуванням у «Налаштуваннях» або в редакторі запуску.</p>}

        <div className="seg pay-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'due'} className={tab === 'due' ? 'on' : ''} onClick={() => setTab('due')}>Без рахунку · {fmtNum(due.length)}</button>
          <button role="tab" aria-selected={tab === 'invoices'} className={tab === 'invoices' ? 'on' : ''} onClick={() => setTab('invoices')}>Рахунки · {fmtNum(invoices.length)}</button>
        </div>

        {tab === 'due' ? (
          due.length === 0 ? <p className="muted pay-empty">Усі запуски у вибірці вже в рахунках або оплачені.</p> : (
            <>
              {canEdit && (
                <div className="pay-bar">
                  <label className="pay-all"><input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(due.map(r => r.id)))} />Усі</label>
                  <input className="pay-label" value={label} onChange={e => setLabel(e.target.value)} placeholder="Рахунок, напр. №12" aria-label="Назва рахунку" />
                  <input type="date" value={invDate} onChange={e => setInvDate(e.target.value || todayISO())} aria-label="Дата рахунку" />
                  <button className="btn primary" disabled={!picked.length || busy} onClick={() => invoice(false)} title="Позначити вибрані запуски як «рахунок виставлено»">
                    <Icon name="file" />Виставити рахунок{picked.length ? ` · ${picked.length} · ${fmtPay(pickedSum, cfg)}` : ''}
                  </button>
                  <button className="btn" disabled={!picked.length || busy} onClick={() => invoice(true)} title="Оплачено без окремого рахунку — дата вище стане датою оплати">
                    <Icon name="check" />Оплачено
                  </button>
                </div>
              )}
              <ul className="pay-list">
                {due.map(r => (
                  <li key={r.id} className={sel.has(r.id) ? 'on' : ''}>
                    {canEdit && <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Вибрати запуск №${launchNo(r)}`} />}
                    <LaunchLine r={r} onOpen={onOpen} />
                    <b className="pay-sum">{fmtPay(payAmount(r, cfg), cfg)}</b>
                  </li>
                ))}
              </ul>
            </>
          )
        ) : invoices.length === 0 ? <p className="muted pay-empty">Рахунків ще немає. Виберіть запуски на вкладці «Без рахунку» і натисніть «Виставити рахунок».</p> : (
          <ul className="inv-list">
            {invoices.map(inv => <InvoiceRow key={inv.key} inv={inv} cfg={cfg} canEdit={canEdit} busy={busy} onOpen={onOpen}
              onPaid={d => run(() => updateMany(inv.launches.map(r => r.id), { pay_status: 'paid', pay_paid_at: d }), `«${inv.label}» позначено оплаченим: ${fmtPay(inv.sum, cfg)}`)}
              onUndo={() => run(() => updateMany(inv.launches.map(r => r.id), inv.paid
                ? { pay_status: 'invoiced', pay_paid_at: null }
                : { pay_status: 'unpaid', pay_invoice: null, pay_invoiced_at: null }), inv.paid ? `Оплату «${inv.label}» скасовано — рахунок знову чекає оплати` : `Рахунок «${inv.label}» скасовано — запуски повернулись у «Без рахунку»`)}
            />)}
          </ul>
        )}

        {err && <div className="notice err">{err}</div>}
        {ok && <div className="notice ok">{ok}</div>}
      </div>
    </div>
  )
}

function LaunchLine({ r, onOpen }: { r: Launch; onOpen: (id: number) => void }) {
  return (
    <button className="pay-launch" onClick={() => onOpen(r.id)} title="Відкрити запуск">
      <span className="muted">№{launchNo(r)}</span>
      <span className="clamp">{r.event_name ?? 'Без назви'}</span>
      <span className="muted small">{[r.city, r.event_date && fmtDate(r.event_date, true), r.campaign_type].filter(Boolean).join(' · ')}</span>
    </button>
  )
}

function InvoiceRow({ inv, cfg, canEdit, busy, onOpen, onPaid, onUndo }: {
  inv: Invoice; cfg: PaymentsConfig; canEdit: boolean; busy: boolean
  onOpen: (id: number) => void; onPaid: (d: string) => void; onUndo: () => void
}) {
  const [open, setOpen] = useState(false)
  const [d, setD] = useState(todayISO())
  return (
    <li className={'inv' + (inv.paid ? ' paid' : '')}>
      <div className="inv-head">
        <button className="inv-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <Icon name={open ? 'arrowDown' : 'arrowRight'} size={16} />
          <span className="inv-title">
            <b>{inv.label}</b>
            <span className="muted small">
              {inv.date ? `виставлено ${fmtDate(inv.date)}` : 'без дати рахунку'} · {fmtNum(inv.launches.length)} запуск.
              {inv.paid && <> · <span className="ok-text">оплачено{inv.paidAt ? ` ${fmtDate(inv.paidAt)}` : ''}</span></>}
            </span>
          </span>
        </button>
        <b className="pay-sum">{fmtPay(inv.sum, cfg)}</b>
      </div>
      {canEdit && (
        <div className="inv-actions">
          {!inv.paid && (
            <>
              <input type="date" value={d} onChange={e => setD(e.target.value || todayISO())} aria-label="Дата оплати" />
              <button className="btn primary small" disabled={busy} onClick={() => onPaid(d)}><Icon name="check" />Оплачено</button>
            </>
          )}
          <button className="btn ghost small" disabled={busy} onClick={() => { if (confirm(inv.paid ? `Скасувати оплату «${inv.label}»?` : `Скасувати рахунок «${inv.label}»? Запуски повернуться в «Без рахунку».`)) onUndo() }}>
            {inv.paid ? 'Скасувати оплату' : 'Скасувати рахунок'}
          </button>
        </div>
      )}
      {open && (
        <ul className="pay-list">
          {inv.launches.map(r => (
            <li key={r.id}>
              <LaunchLine r={r} onOpen={onOpen} />
              <b className="pay-sum">{fmtPay(payAmount(r, cfg), cfg)}</b>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
