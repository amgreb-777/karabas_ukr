import { useEffect, useMemo, useRef, useState } from 'react'
import type { Launch, LaunchDraft, LaunchReport, Venue } from '../types'
import { supabase } from '../supabase'
import { adsManagerUrl, campaignName, daysUntil, eventTimeSource, fmtDate, launchNo, TEATR_SOURCE, todayISO } from '../lib/format'
import { Icon } from './Icon'
import { REPORT_ACCEPT } from './ReportButton'
import { downloadReport, openReport, uniqueLabel } from '../lib/useReports'
import { currencySymbol, displayCurrency, launchCurrency, nativeLaunch } from '../lib/money'
import { CHECK_COLS, checkIssues, launchChecks } from '../lib/checklist'
import { fmtPay, fmtPayNative, PAY_LABEL, payAmount, payAmountNative, payState, usePayments } from '../lib/payments'

interface Props {
  launch: Launch | null
  seed: LaunchDraft | null
  canEdit: boolean
  suggestions: { types: string[]; cities: string[]; events: string[] }
  onClose: () => void
  onSave: (d: LaunchDraft) => Promise<void>
  onDelete?: () => Promise<void>
  onDuplicate?: () => void
  reports?: LaunchReport[]
  onUploadReport?: (f: File) => Promise<void>
  onRemoveReport?: (r: LaunchReport) => Promise<void>
}

const EMPTY: LaunchDraft = {
  campaign_type: 'Бюджет Орг',
  task_date: todayISO(),
  start_date: todayISO(),
  event_date: null,
  event_time: '',
  event_time_source: null,
  event_name: '',
  city: '',
  venue: '',
  venue_id: null,
  venue_source: null,
  hall_capacity: null,
  event_url: '',
  adset_id: '',
  ads_manager_url: '',
  status: 'в показе',
  daily_budget: null,
  total_budget: null,
  budget_note: '',
  note: '',
  creative_link: '',
  is_launched: false,
  is_reported: false,
  brief: '',
  ad_text: '',
  headline: '',
  meta_status: '',
  meta_ad_link: '',
  first_impression_date: null,
  last_impression_date: null,
  spent_usd: null,
  meta_comment: '',
  pay_rate: null,
  pay_status: null,
  pay_invoice: '',
  pay_invoiced_at: null,
  pay_paid_at: null,
}

const SRC_SHORT: Record<string, string> = { sheet: 'з таблиці', site: 'з сайту', sales: 'зі звіту продажів', manual: 'вручну' }

const EDITABLE = Object.keys(EMPTY) as (keyof LaunchDraft)[]

export default function LaunchEditor({ launch, seed, canEdit, suggestions, onClose, onSave, onDelete, onDuplicate, reports, onUploadReport, onRemoveReport }: Props) {
  const initial = useMemo<LaunchDraft>(() => {
    // Суми редагуємо у валюті кабінету, а не у валюті показу
    const src: LaunchDraft = launch ? nativeLaunch(launch) : nativeLaunch({ ...EMPTY, ...(seed ?? {}) })
    const out: LaunchDraft = {}
    for (const k of EDITABLE) (out as Record<string, unknown>)[k] = (src as Record<string, unknown>)[k] ?? (typeof EMPTY[k] === 'string' ? '' : EMPTY[k])
    return out
  }, [launch, seed])
  const [f, setF] = useState<LaunchDraft>(initial)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const ro = !canEdit
  const pay = usePayments()

  useEffect(() => setF(initial), [initial])
  // Зали міста з довідника — підказки для «Місця проведення» і ємність залу
  const [halls, setHalls] = useState<Venue[]>([])
  const cityKey = (f.city ?? '').trim()
  useEffect(() => {
    if (!cityKey) { setHalls([]); return }
    let alive = true
    const t = setTimeout(async () => {
      const { data } = await supabase.from('venues').select('id, name, city, country, capacity, address').ilike('city', cityKey).order('name').limit(500)
      if (alive) setHalls((data ?? []) as Venue[])
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [cityKey])
  /** Підказки залів: загальна назва («Новый зал»), що повторюється в місті, — з адресою, щоб розрізнити зали. */
  const hallOpts = useMemo(() => {
    const low = (s: string) => s.trim().toLowerCase()
    const cnt = new Map<string, number>()
    for (const h of halls) cnt.set(low(h.name), (cnt.get(low(h.name)) ?? 0) + 1)
    const seen = new Set<string>(), out: { v: Venue; label: string }[] = []
    for (const h of halls) {
      const label = (cnt.get(low(h.name)) ?? 0) > 1 && h.address ? `${h.name.trim()} — ${h.address}` : h.name.trim()
      if (!seen.has(low(label))) { seen.add(low(label)); out.push({ v: h, label }) }
    }
    return out
  }, [halls])
  /** Ввели місце вручну: якщо назва точно збігається із залом міста — підставляємо зал і його ємність. */
  const setVenue = (v: string) => setF(p => {
    const hit = hallOpts.find(o => o.label.toLowerCase() === v.trim().toLowerCase())?.v
    return { ...p, venue: v, venue_source: v.trim() ? 'manual' : null, venue_id: hit?.id ?? null, hall_capacity: hit ? hit.capacity : p.hall_capacity }
  })
  const drawer = useRef<HTMLFormElement>(null)
  const dirtyRef = useRef(false)
  /** Закрити; незбережені зміни — лише після підтвердження (і мишею, і клавішею Escape) */
  const tryClose = () => (!dirtyRef.current || confirm('Закрити без збереження?')) && onClose()
  const tryCloseRef = useRef(tryClose)
  tryCloseRef.current = tryClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { tryCloseRef.current(); return }
      // Tab не виходить за межі редактора, поки він відкритий
      if (e.key !== 'Tab' || !drawer.current) return
      const items = [...drawer.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0], last = items[items.length - 1]
      const inside = drawer.current.contains(document.activeElement)
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    document.body.classList.add('no-scroll')
    drawer.current?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.classList.remove('no-scroll')
    }
  }, [])

  const set = <K extends keyof LaunchDraft>(k: K, v: LaunchDraft[K]) => setF(p => ({ ...p, [k]: v }))
  const txt = (k: keyof LaunchDraft) => ({
    value: (f[k] as string | null) ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => set(k, e.target.value as never),
    readOnly: ro,
  })
  const num = (k: keyof LaunchDraft) => ({
    type: 'number',
    step: '0.01',
    min: 0,
    inputMode: 'decimal' as const,
    value: f[k] === null || f[k] === undefined ? '' : String(f[k]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, (e.target.value === '' ? null : Number(e.target.value)) as never),
    readOnly: ro,
  })
  const date = (k: keyof LaunchDraft) => ({
    type: 'date',
    value: (f[k] as string | null) ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, (e.target.value || null) as never),
    readOnly: ro,
  })

  const name = campaignName(f)
  const cur = currencySymbol(launchCurrency({ adset_id: f.adset_id ?? null, ad_account_id: launch?.ad_account_id ?? null }))
  const dleft = daysUntil(f.event_date ?? null)
  const amUrl = adsManagerUrl(f)
  const dirty = JSON.stringify(f) !== JSON.stringify(initial)
  dirtyRef.current = dirty

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (ro) return
    setBusy(true)
    setErr(null)
    try {
      const out: LaunchDraft = {}
      for (const k of EDITABLE) {
        const v = f[k]
        ;(out as Record<string, unknown>)[k] = typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v
      }
      out.status = out.status || 'в показе'
      if (!launch && seed?.source) out.source = seed.source
      await onSave(out)
    } catch (e2) {
      setErr((e2 as Error).message)
      setBusy(false)
    }
  }

  async function del() {
    if (!onDelete || !confirm('Видалити цей запуск? Дію не можна скасувати.')) return
    setBusy(true)
    try {
      await onDelete()
    } catch (e2) {
      setErr((e2 as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="drawer-backdrop" onMouseDown={e => e.target === e.currentTarget && tryClose()}>
      <form className="drawer" onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="launch-editor-title" tabIndex={-1} ref={drawer}>
        <header className="drawer-head">
          <div>
            <span className="muted small">{launch ? `Запуск №${launchNo(launch)}${launch.source === TEATR_SOURCE ? ' · teatr.org' : ''}` : 'Новий запуск'}{launch && ` · оновлено ${fmtDate(launch.updated_at.slice(0, 10))}`}</span>
            <h2 id="launch-editor-title">{f.event_name || 'Без назви'}</h2>
          </div>
          <button type="button" className="btn ghost icon-only" onClick={tryClose} aria-label="Закрити"><Icon name="close" /></button>
        </header>

        <div className="drawer-body">
          {launch && (() => {
            // Чекліст за поточними значеннями форми (поверх збережених даних Meta)
            const cs = launchChecks({ ...launch, ...f } as Launch, todayISO())
            const issues = checkIssues(cs)
            return (
              <div className={'le-checks' + (issues.some(c => c.state === 'bad') ? ' has-bad' : issues.length ? ' has-warn' : ' all-ok')} role="status">
                <b>{issues.length ? `Чекліст: ${issues.length} ${issues.length === 1 ? 'пункт' : issues.length < 5 ? 'пункти' : 'пунктів'} до перевірки` : 'Чекліст: усе заповнено, розбіжностей немає'}</b>
                <ul>
                  {cs.map(c => (
                    <li key={c.key} className={'chk ' + c.state} title={c.text}>
                      <span className="chk-ic">{c.state === 'ok' ? '✓' : c.state === 'bad' ? '✕' : c.state === 'warn' ? '!' : '–'}</span>
                      {CHECK_COLS.find(x => x.key === c.key)?.label}{c.state !== 'ok' && c.state !== 'na' ? `: ${c.text}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })()}
          <div className="cname">
            <span className="muted small">Назва в рекламному кабінеті</span>
            <div className="cname-row">
              <code>{name}</code>
              <button type="button" className="btn ghost icon-only small" title="Копіювати" aria-label="Копіювати назву" onClick={() => { navigator.clipboard?.writeText(name); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
                <Icon name={copied ? 'check' : 'copy'} size={16} />
              </button>
            </div>
          </div>

          <fieldset>
            <legend>Основне</legend>
            <div className="fgrid">
              <label className="field span-2"><span>Назва події *</span><input required list="dl-events" {...txt('event_name')} /></label>
              <label className="field"><span>Тип РК</span><input list="dl-types" {...txt('campaign_type')} /></label>
              <label className="field"><span>Місто</span><input list="dl-cities" {...txt('city')} /></label>
              <label className="field span-2"><span>Місце проведення {f.venue_source && f.venue && <em className="muted small">· {f.venue_source === 'site' ? 'з сайту' : 'вручну'}</em>}</span>
                <input list="dl-venues" {...txt('venue')} placeholder={halls.length ? `${halls.length} залів міста в довіднику` : 'Палац культури …'}
                  onChange={e => setVenue(e.target.value)} />
              </label>
              <label className="field"><span>Ємність залу</span>
                <input type="number" min={1} step={1} inputMode="numeric" readOnly={ro} placeholder="місць"
                  value={f.hall_capacity ?? ''} onChange={e => set('hall_capacity', e.target.value === '' ? null : Math.round(Number(e.target.value)))} />
              </label>
              <label className="field"><span>Дата події {dleft !== null && dleft >= 0 && <em className="dleft">{dleft === 0 ? 'сьогодні' : `через ${dleft} дн`}</em>}</span><input {...date('event_date')} /></label>
              <label className="field"><span>Час події {f.event_time_source && f.event_time && <em className="muted small" title={eventTimeSource(f.event_time_source)}>· {SRC_SHORT[f.event_time_source] ?? f.event_time_source}</em>}</span>
                <input {...txt('event_time')} placeholder="19:00" inputMode="numeric" title="Час початку; кілька сеансів — через кому: 12:00, 15:00"
                  onChange={e => setF(p => ({ ...p, event_time: e.target.value, event_time_source: e.target.value.trim() ? 'manual' : null }))} />
              </label>
              <label className="field"><span>Статус</span>
                <select {...txt('status')} disabled={ro}>
                  <option value="в показе">в показі</option>
                  <option value="стоп">стоп</option>
                </select>
              </label>
              <label className="field"><span>Задача на запуск</span><input {...date('task_date')} /></label>
              <label className="field"><span>Старт РК</span><input {...date('start_date')} /></label>
              <label className="field span-2"><span>URL події {f.event_url && <a href={f.event_url} target="_blank" rel="noreferrer"><Icon name="external" size={13} /></a>}</span><input type="url" {...txt('event_url')} placeholder="https://…karabas.com/…" /></label>
              <label className="field"><span>ID групи (ad set)</span><input inputMode="numeric" {...txt('adset_id')} /></label>
              <label className="field span-2"><span>Ads Manager {amUrl && <a href={amUrl} target="_blank" rel="noreferrer" title="Відкрити в Ads Manager"><Icon name="external" size={13} /></a>}</span><input type="url" {...txt('ads_manager_url')} placeholder={amUrl && !f.ads_manager_url ? 'Сформується автоматично з ID групи' : 'https://adsmanager.facebook.com/…'} /></label>
              <div className="field checks-field">
                <label className="check"><input type="checkbox" checked={!!f.is_launched} disabled={ro} onChange={e => set('is_launched', e.target.checked)} /> Запуск</label>
                <label className="check"><input type="checkbox" checked={!!f.is_reported} disabled={ro} onChange={e => set('is_reported', e.target.checked)} /> Звіт</label>
              </div>
            </div>
          </fieldset>

          <fieldset>
            <legend>Бюджет</legend>
            <div className="fgrid">
              <label className="field"><span>Добовий бюджет, {cur}</span><input {...num('daily_budget')} /></label>
              <label className="field"><span>Загальний бюджет, {cur}</span><input {...num('total_budget')} /></label>
              <label className="field span-2"><span>Уточнення бюджету</span><textarea rows={2} {...txt('budget_note')} placeholder="напр. з 10.01 по 20.01, продовжено…" /></label>
            </div>
          </fieldset>

          {pay.enabled && (() => {
            const st = payState({ pay_status: f.pay_status ?? null, pay_rate: f.pay_rate ?? null, is_launched: !!f.is_launched, first_impression_date: f.first_impression_date ?? null, spent_usd: f.spent_usd ?? null })
            const pf = { pay_status: f.pay_status ?? null, pay_rate: f.pay_rate ?? null, is_launched: !!f.is_launched, first_impression_date: f.first_impression_date ?? null, spent_usd: f.spent_usd ?? null, pay_paid_at: f.pay_paid_at ?? null, pay_invoiced_at: f.pay_invoiced_at ?? null }
            const amount = payAmount(pf, pay)
            // Ставка задається у валюті оплат; якщо показ в іншій — поруч і перерахована сума
            const native = pay.currency !== displayCurrency() ? ` (${fmtPayNative(payAmountNative(pf, pay), pay)})` : ''
            return (
              <fieldset>
                <legend>Оплата за запуск</legend>
                <div className="fgrid">
                  <label className="field"><span>Статус оплати</span>
                    <select value={f.pay_status ?? ''} disabled={ro} onChange={e => {
                      const v = (e.target.value || null) as LaunchDraft['pay_status']
                      setF(p => ({
                        ...p,
                        pay_status: v,
                        // Дата підставляється сьогоднішня — її можна змінити
                        pay_invoiced_at: v === 'invoiced' && !p.pay_invoiced_at ? todayISO() : p.pay_invoiced_at,
                        pay_paid_at: v === 'paid' ? p.pay_paid_at || todayISO() : p.pay_paid_at,
                      }))
                    }}>
                      <option value="">Авто: {f.is_launched || f.first_impression_date || (f.spent_usd ?? 0) > 0 ? 'не оплачено' : 'до оплати після запуску'}</option>
                      <option value="unpaid">{PAY_LABEL.unpaid}</option>
                      <option value="invoiced">{PAY_LABEL.invoiced}</option>
                      <option value="paid">{PAY_LABEL.paid}</option>
                      <option value="free">{PAY_LABEL.free}</option>
                    </select>
                  </label>
                  <label className="field"><span>Ставка, {currencySymbol(pay.currency)}</span>
                    <input {...num('pay_rate')} placeholder={pay.rate != null ? `${pay.rate} — за замовчуванням` : 'не задано в «Налаштуваннях»'} />
                  </label>
                  <label className="field span-2"><span>Рахунок</span><input {...txt('pay_invoice')} placeholder="напр. №12 від 08.10 — запуски з однаковим рахунком об’єднуються" /></label>
                  <label className="field"><span>Рахунок виставлено</span><input {...date('pay_invoiced_at')} /></label>
                  <label className="field"><span>Оплачено</span><input {...date('pay_paid_at')} /></label>
                  <p className="muted small span-2 pay-note">
                    {st === 'none' ? 'Запуск ще не відбувся — до оплати не рахується.' : st === 'free' ? 'Запуск не оплачується.' : `${PAY_LABEL[st]} · ${amount ? fmtPay(amount, pay) + native : 'ставку не задано'}`}
                  </p>
                </div>
              </fieldset>
            )
          })()}

          <fieldset>
            <legend>Завдання та креатив</legend>
            <div className="fgrid">
              <label className="field span-2"><span>Завдання на запуск</span><textarea rows={4} {...txt('brief')} /></label>
              <label className="field span-2"><span>Примітка</span><textarea rows={2} {...txt('note')} /></label>
              <label className="field span-2"><span>Посилання на крео</span><input {...txt('creative_link')} /></label>
              <label className="field span-2"><span>Текст оголошення</span><textarea rows={3} {...txt('ad_text')} /></label>
              <label className="field span-2"><span>Заголовок</span><input {...txt('headline')} /></label>
            </div>
          </fieldset>

          <fieldset>
            <legend>Дані з кабінету Meta</legend>
            <div className="fgrid">
              <label className="field span-2"><span>Статус групи у кабінеті META</span><input {...txt('meta_status')} /></label>
              <label className="field"><span>Перший день з показами</span><input {...date('first_impression_date')} /></label>
              <label className="field"><span>Останній день з показами</span><input {...date('last_impression_date')} /></label>
              <label className="field"><span>Витрачено, {cur}</span><input {...num('spent_usd')} /></label>
              <label className="field"><span>Посилання в оголошенні</span><input {...txt('meta_ad_link')} /></label>
              <label className="field span-2"><span>Примітка (Meta)</span><textarea rows={2} {...txt('meta_comment')} /></label>
            </div>
          </fieldset>

          {launch && (
            <fieldset>
              <legend>Звіти (скриншоти Ads Manager)</legend>
              <ReportsList reports={reports ?? []} canEdit={canEdit} onUpload={onUploadReport} onRemove={onRemoveReport} onError={setErr} />
            </fieldset>
          )}

          <datalist id="dl-types">{suggestions.types.map(t => <option key={t} value={t} />)}</datalist>
          <datalist id="dl-venues">{hallOpts.map(({ v: h, label }) => <option key={h.id} value={label}>{h.capacity ? `${h.capacity} місць` : ''}</option>)}</datalist>
          <datalist id="dl-cities">{suggestions.cities.map(t => <option key={t} value={t} />)}</datalist>
          <datalist id="dl-events">{suggestions.events.map(t => <option key={t} value={t} />)}</datalist>
          {err && <div className="notice err">{err}</div>}
        </div>

        <footer className="drawer-foot">
          {canEdit && onDelete && <button type="button" className="btn ghost danger" onClick={del} disabled={busy} aria-label="Видалити запуск"><Icon name="trash" /><span className="hide-sm">Видалити</span></button>}
          {canEdit && onDuplicate && <button type="button" className="btn ghost" onClick={onDuplicate} disabled={busy} title="Створити копію для іншого міста/дати"><Icon name="duplicate" /><span className="hide-sm">Дублювати</span></button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>{canEdit ? 'Скасувати' : 'Закрити'}</button>
          {canEdit && <button className="btn primary" disabled={busy || (!dirty && !!launch)}>{busy ? 'Збереження…' : launch ? 'Зберегти' : 'Створити'}</button>}
        </footer>
      </form>
    </div>
  )
}

function ReportsList({ reports, canEdit, onUpload, onRemove, onError }: {
  reports: LaunchReport[]
  canEdit: boolean
  onUpload?: (f: File) => Promise<void>
  onRemove?: (r: LaunchReport) => Promise<void>
  onError: (m: string) => void
}) {
  const [busy, setBusy] = useState<number | 'up' | null>(null)
  async function run(key: number | 'up', fn: () => Promise<void>) {
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="rep-list">
      {reports.length === 0 && <p className="muted small">Звітів ще немає.</p>}
      {reports.map((r, i) => (
        <div key={r.id} className="rep-row">
          <Icon name="download" size={15} />
          <span className="rep-row-label" title={r.file_name}>{uniqueLabel(reports, i)}</span>
          <button type="button" className="btn ghost small" disabled={busy !== null} onClick={() => run(r.id, () => downloadReport(r))}>Скачати</button>
          <button type="button" className="btn ghost icon-only small" disabled={busy !== null} onClick={() => run(r.id, () => openReport(r))} title="Переглянути" aria-label="Переглянути"><Icon name="eye" size={15} /></button>
          {canEdit && onRemove && (
            <button type="button" className="btn ghost icon-only small danger" disabled={busy !== null} title="Видалити звіт" aria-label="Видалити звіт"
              onClick={() => confirm('Видалити цей звіт?') && run(r.id, () => onRemove(r))}><Icon name="trash" size={15} /></button>
          )}
        </div>
      ))}
      {canEdit && onUpload && (
        <label className={'btn small rep-upload' + (busy === 'up' ? ' is-busy' : '')}>
          <Icon name="upload" size={15} /> {busy === 'up' ? 'Завантаження…' : 'Додати скриншот'}
          <input type="file" accept={REPORT_ACCEPT} hidden disabled={busy !== null}
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run('up', () => onUpload(f)) }} />
        </label>
      )}
    </div>
  )
}
