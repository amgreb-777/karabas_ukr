import { useEffect, useState } from 'react'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import { Icon } from '../components/Icon'
import SiteCostsSection from '../components/SiteCostsSection'
import { reloadAdAccounts, useAdAccounts, type AdAccount } from '../lib/accounts'
import { savePayments, usePayments } from '../lib/payments'
import { CURRENCY_NAME } from '../lib/money'
import { newSource, parseSheetUrl, saveSheets, SHEET_FORMATS, sheetUrl, useSheets, type SheetFormat, type WorkSheet } from '../lib/sheets'

type ReportLink = { id: number; url: string; label: string | null; active: boolean; created_at: string }
type CheckedAccount = { id: string; name: string; currency: string | null; status: number | null; business_id: string | null; business_name: string | null }
type CheckedReport = { url: string; rows: number; events: number; meta: Record<string, string> }

/** Статуси кабінету Meta (account_status). */
const ACC_STATUS: Record<number, [label: string, ok: boolean]> = {
  1: ['активний', true],
  2: ['вимкнений', false],
  3: ['є несплачений рахунок', false],
  7: ['на перевірці', false],
  8: ['очікує розрахунку', false],
  9: ['пільговий період оплати', true],
  100: ['очікує закриття', false],
  101: ['закритий', false],
}

async function callFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    let msg = error.message
    if (error instanceof FunctionsHttpError) {
      try { msg = (await error.context.json()).error ?? msg } catch { /* ignore */ }
    }
    throw new Error(msg)
  }
  if (data?.ok === false) throw new Error(data.error ?? 'Не вдалося перевірити')
  return data as T
}

/** «act_123», посилання з Ads Manager (…act=123…) чи просто цифри → ID кабінету. */
export function parseAccountId(raw: string): string | null {
  const s = raw.trim()
  const m = s.match(/[?&]act=(\d{5,20})/) ?? s.match(/^(?:act_)?(\d{5,20})$/)
  return m ? m[1] : null
}

export default function Settings() {
  return (
    <div className="page settings">
      <div className="page-head">
        <div>
          <h1>Налаштування</h1>
          <p className="muted">Звідки робочий простір бере дані: рекламні кабінети Meta, звіти продажів Karabas і робочі Google-таблиці, а також витрати на роботу сайту. Змінювати може лише власник.</p>
        </div>
      </div>
      <AccountsSection />
      <ReportsSection />
      <SheetsSection />
      <PaymentsSection />
      <SiteCostsSection />
    </div>
  )
}

function AccountsSection() {
  const accounts = useAdAccounts()
  const [raw, setRaw] = useState('')
  const [checked, setChecked] = useState<CheckedAccount | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const id = parseAccountId(raw)
  const exists = !!id && !!accounts?.some(a => a.id === id)

  async function run(key: string, f: () => Promise<void>) {
    setBusy(key)
    setErr(null)
    setOk(null)
    try { await f() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const check = () => run('check', async () => {
    setChecked(null)
    if (!id) throw new Error('Вкажіть ID кабінету: лише цифри, «act_…» або посилання з Ads Manager')
    const res = await callFn<{ account: CheckedAccount }>('account-spend', { check: id })
    setChecked(res.account)
  })
  const add = () => run('add', async () => {
    if (!checked) return
    const position = Math.max(0, ...(accounts ?? []).map(a => a.position)) + 1
    const { error } = await supabase.from('ad_accounts').insert({
      id: checked.id, name: checked.name || null, currency: checked.currency ?? 'USD', business_id: checked.business_id, position, active: true,
      note: checked.business_name ? `Власник у Meta: ${checked.business_name}` : null,
    })
    if (error) throw new Error(error.code === '23505' ? 'Цей кабінет уже додано' : error.message)
    await reloadAdAccounts()
    setOk(`Кабінет «${checked.name || checked.id}» додано. Витрати й групи з нього підтягнуться під час наступного оновлення даних.`)
    setRaw('')
    setChecked(null)
  })
  const patch = (a: AdAccount, p: Partial<AdAccount>) => run('row' + a.id, async () => {
    const { error } = await supabase.from('ad_accounts').update({ ...p, updated_at: new Date().toISOString() }).eq('id', a.id)
    if (error) throw new Error(error.message)
    await reloadAdAccounts()
  })
  const refresh = (a: AdAccount) => run('row' + a.id, async () => {
    const res = await callFn<{ account: CheckedAccount }>('account-spend', { check: a.id })
    const c = res.account
    const { error } = await supabase.from('ad_accounts').update({
      // Збережений бізнес не чіпаємо: посилання в Ads Manager можуть іти через бізнес-партнера, а не власника кабінету
      name: c.name || a.name, currency: c.currency ?? a.currency, business_id: a.business_id ?? c.business_id,
      note: c.business_name ? `Власник у Meta: ${c.business_name}` : a.note, updated_at: new Date().toISOString(),
    }).eq('id', a.id)
    if (error) throw new Error(error.message)
    await reloadAdAccounts()
    const st = c.status !== null ? ACC_STATUS[c.status]?.[0] : null
    setOk(`«${c.name || a.id}» доступний${st ? `, статус у Meta: ${st}` : ''}. Дані оновлено.`)
  })
  const move = (i: number, dir: -1 | 1) => run('move', async () => {
    const list = [...(accounts ?? [])]
    const j = i + dir
    if (j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j], list[i]]
    for (const [k, a] of list.entries()) {
      if (a.position === k + 1) continue
      const { error } = await supabase.from('ad_accounts').update({ position: k + 1 }).eq('id', a.id)
      if (error) throw new Error(error.message)
    }
    await reloadAdAccounts()
  })
  const remove = (a: AdAccount) => {
    if (!confirm(`Видалити кабінет «${a.name || a.id}» з робочого простору?\n\nУ Meta нічого не зміниться. Збережена статистика лишиться в базі, але кабінет зникне з дашборду й динаміки. Якщо потрібно лише тимчасово не показувати його — краще вимкніть.`)) return
    run('row' + a.id, async () => {
      const { error } = await supabase.from('ad_accounts').delete().eq('id', a.id)
      if (error) throw new Error(error.message)
      await reloadAdAccounts()
    })
  }

  const st = checked?.status != null ? ACC_STATUS[checked.status] : undefined
  return (
    <section className="card set-section">
      <div className="set-head">
        <h3>Рекламні кабінети Meta {accounts && <span className="muted">· {accounts.length}</span>}</h3>
        <p className="muted small">Порядок задає нумерацію «Кабінет 1, 2…» на дашборді й у динаміці. Вимкнений кабінет не опитується і не показується.</p>
      </div>

      {accounts === null ? (
        <p className="muted">Завантаження…</p>
      ) : accounts.length === 0 ? (
        <p className="muted">Кабінетів ще немає — додайте перший нижче.</p>
      ) : (
        <ul className="set-list">
          {accounts.map((a, i) => (
            <li key={a.id} className={a.active ? '' : 'off'}>
              <span className="set-num" aria-hidden>{i + 1}</span>
              <div className="set-main">
                <input className="set-name" defaultValue={a.name ?? ''} placeholder="Назва кабінету" aria-label={`Назва кабінету ${a.id}`}
                  onBlur={e => { const v = e.target.value.trim(); if (v !== (a.name ?? '')) patch(a, { name: v || null }) }} />
                <div className="muted small set-meta">
                  <span className="mono">act_{a.id}</span>
                  <span>{a.currency}</span>
                  {a.note && <span>{a.note}</span>}
                  {!a.active && <span className="set-tag">вимкнено</span>}
                </div>
              </div>
              <div className="set-actions">
                <label className="set-toggle" title={a.active ? 'Вимкнути: не опитувати й не показувати' : 'Увімкнути'}>
                  <input type="checkbox" checked={a.active} disabled={busy !== null} onChange={e => patch(a, { active: e.target.checked })} />
                  <span>Активний</span>
                </label>
                <button className="btn ghost icon-only" title="Вище" aria-label="Вище" disabled={i === 0 || busy !== null} onClick={() => move(i, -1)}><Icon name="arrowUp" /></button>
                <button className="btn ghost icon-only" title="Нижче" aria-label="Нижче" disabled={i === accounts.length - 1 || busy !== null} onClick={() => move(i, 1)}><Icon name="arrowDown" /></button>
                <button className="btn ghost icon-only" title="Перевірити доступ і оновити назву, валюту" aria-label="Перевірити доступ" disabled={busy !== null} onClick={() => refresh(a)}>
                  <Icon name="refresh" className={busy === 'row' + a.id ? 'spin' : undefined} />
                </button>
                <a className="btn ghost icon-only" title="Відкрити в Ads Manager" aria-label="Відкрити в Ads Manager" target="_blank" rel="noreferrer"
                  href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${a.id}${a.business_id ? `&business_id=${a.business_id}` : ''}`}><Icon name="external" /></a>
                <button className="btn ghost icon-only danger" title="Видалити" aria-label="Видалити" disabled={busy !== null} onClick={() => remove(a)}><Icon name="trash" /></button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="set-add" onSubmit={e => { e.preventDefault(); if (checked && checked.id === id) add(); else check() }}>
        <h4>Додати кабінет</h4>
        <div className="set-add-row">
          <input value={raw} onChange={e => { setRaw(e.target.value); setChecked(null) }} placeholder="ID кабінету, act_… або посилання з Ads Manager" aria-label="ID кабінету" inputMode="text" />
          <button type="button" className="btn" disabled={!raw.trim() || busy !== null || exists} onClick={check}>
            <Icon name="search" className={busy === 'check' ? 'spin' : undefined} />{busy === 'check' ? 'Перевірка…' : 'Перевірити'}
          </button>
        </div>
        {exists && <p className="muted small">Цей кабінет уже є в списку.</p>}
        {raw.trim() && !id && <p className="muted small">Не схоже на ID кабінету: потрібні лише цифри (наприклад 1259005031722041).</p>}
        {checked && checked.id === id && (
          <div className="set-preview">
            <div>
              <b>{checked.name || 'Без назви'}</b>
              <div className="muted small set-meta">
                <span className="mono">act_{checked.id}</span>
                <span>Валюта {checked.currency ?? '—'}</span>
                {checked.business_name && <span>Бізнес: {checked.business_name}</span>}
                {st && <span className={st[1] ? 'ok-text' : 'err-text'}>{st[0]}</span>}
              </div>
            </div>
            <button type="submit" className="btn primary" disabled={busy !== null}><Icon name="plus" />{busy === 'add' ? 'Додаю…' : 'Додати кабінет'}</button>
          </div>
        )}
        <p className="muted small">Перевірка звертається до Meta від імені токена робочого простору: якщо кабінет не знайдено — у користувача токена немає доступу до нього в Business Manager.</p>
      </form>
      {err && <div className="notice err">{err}</div>}
      {ok && <div className="notice ok">{ok}</div>}
    </section>
  )
}

function ReportsSection() {
  const [links, setLinks] = useState<ReportLink[] | null>(null)
  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [checked, setChecked] = useState<CheckedReport | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  async function load() {
    const { data, error } = await supabase.from('sales_report_links').select('id,url,label,active,created_at').order('id')
    if (error) setErr(error.message)
    setLinks((data ?? []) as ReportLink[])
  }
  useEffect(() => { load() }, [])

  async function run(key: string, f: () => Promise<void>) {
    setBusy(key)
    setErr(null)
    setOk(null)
    try { await f() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const norm = url.trim()
  const exists = !!links?.some(l => l.url === norm)
  const check = () => run('check', async () => {
    setChecked(null)
    const res = await callFn<CheckedReport>('sync-sales', { check_report_url: norm })
    setChecked(res)
  })
  const add = () => run('add', async () => {
    if (!checked) return
    const { error } = await supabase.from('sales_report_links').insert({ url: checked.url, label: label.trim() || `Звіт ${(links?.length ?? 0) + 1}` })
    if (error) throw new Error(error.code === '23505' ? 'Це посилання вже додано' : error.message)
    await load()
    setOk('Звіт додано. Продажі з нього підтягнуться під час щоденного оновлення о 9:00 або кнопкою «Оновити продажі» у «Запусках».')
    setUrl('')
    setLabel('')
    setChecked(null)
  })
  const patch = (l: ReportLink, p: Partial<ReportLink>) => run('row' + l.id, async () => {
    const { error } = await supabase.from('sales_report_links').update(p).eq('id', l.id)
    if (error) throw new Error(error.message)
    await load()
  })
  const remove = (l: ReportLink) => {
    if (!confirm(`Видалити «${l.label || l.url}»?\n\nВже завантажені продажі лишаться, але нові дані з цього звіту більше не надходитимуть.`)) return
    run('row' + l.id, async () => {
      const { error } = await supabase.from('sales_report_links').delete().eq('id', l.id)
      if (error) throw new Error(error.message)
      await load()
    })
  }
  const period = (m: Record<string, string>) => [m['Период продаж'] && `продажі: ${m['Период продаж']}`, m['Период мероприятий'] && `події: ${m['Период мероприятий']}`].filter(Boolean).join(' · ')

  return (
    <section className="card set-section">
      <div className="set-head">
        <h3>Звіти продажів Karabas {links && <span className="muted">· {links.length}</span>}</h3>
        <p className="muted small">Посилання на звіти sale.karabas.com, з яких щодня береться «Продаж білетів факт». Однакові рядки з різних звітів не дублюються.</p>
      </div>

      {links === null ? (
        <p className="muted">Завантаження…</p>
      ) : links.length === 0 ? (
        <p className="muted">Звітів ще немає — додайте перше посилання нижче.</p>
      ) : (
        <ul className="set-list">
          {links.map((l, i) => (
            <li key={l.id} className={l.active ? '' : 'off'}>
              <span className="set-num" aria-hidden>{i + 1}</span>
              <div className="set-main">
                <input className="set-name" defaultValue={l.label ?? ''} placeholder="Назва звіту" aria-label={`Назва звіту ${i + 1}`}
                  onBlur={e => { const v = e.target.value.trim(); if (v !== (l.label ?? '')) patch(l, { label: v || null }) }} />
                <div className="muted small set-meta">
                  <span className="mono set-url" title={l.url}>{l.url.replace(/^https:\/\//, '')}</span>
                  {!l.active && <span className="set-tag">вимкнено</span>}
                </div>
              </div>
              <div className="set-actions">
                <label className="set-toggle" title={l.active ? 'Вимкнути: не брати продажі з цього звіту' : 'Увімкнути'}>
                  <input type="checkbox" checked={l.active} disabled={busy !== null} onChange={e => patch(l, { active: e.target.checked })} />
                  <span>Активний</span>
                </label>
                <a className="btn ghost icon-only" title="Відкрити звіт" aria-label="Відкрити звіт" href={l.url} target="_blank" rel="noreferrer"><Icon name="external" /></a>
                <button className="btn ghost icon-only danger" title="Видалити" aria-label="Видалити" disabled={busy !== null} onClick={() => remove(l)}><Icon name="trash" /></button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="set-add" onSubmit={e => { e.preventDefault(); if (checked && checked.url === norm) add(); else check() }}>
        <h4>Додати звіт</h4>
        <div className="set-add-row">
          <input value={url} onChange={e => { setUrl(e.target.value); setChecked(null) }} placeholder="https://sale.karabas.com/Link.aspx?view=…" aria-label="Посилання на звіт" inputMode="url" />
          <button type="button" className="btn" disabled={!norm || busy !== null || exists} onClick={check}>
            <Icon name="search" className={busy === 'check' ? 'spin' : undefined} />{busy === 'check' ? 'Відкриваю звіт…' : 'Перевірити'}
          </button>
        </div>
        {exists && <p className="muted small">Це посилання вже є в списку.</p>}
        {checked && checked.url === norm && (
          <div className="set-preview">
            <div>
              <b>Звіт відкривається</b>
              <div className="muted small set-meta">
                <span>{checked.events} подій</span>
                <span>{checked.rows} рядків</span>
                {period(checked.meta) && <span>{period(checked.meta)}</span>}
              </div>
              <input className="set-label" value={label} onChange={e => setLabel(e.target.value)} placeholder={`Назва (необов'язково), напр. «Звіт ${(links?.length ?? 0) + 1}»`} aria-label="Назва звіту" />
            </div>
            <button type="submit" className="btn primary" disabled={busy !== null}><Icon name="plus" />{busy === 'add' ? 'Додаю…' : 'Додати звіт'}</button>
          </div>
        )}
        <p className="muted small">Перевірка відкриває звіт на сервері, нічого не записуючи. Великий звіт може відкриватися до хвилини.</p>
      </form>
      {err && <div className="notice err">{err}</div>}
      {ok && <div className="notice ok">{ok}</div>}
    </section>
  )
}

type CheckedSheet = {
  rows: number; years: Record<string, number>; paid: number; invoiced: number
  launched?: number; adsets_matched?: number; adsets_total?: number; adsets_error?: string | null; unmatched?: string[]
  last: { row_no: number; event_name: string | null; city: string | null; event_date: string | null }[]
}

function SheetsSection() {
  const sheets = useSheets()
  const [url, setUrl] = useState('')
  const [format, setFormat] = useState<SheetFormat>('eu_region')
  const [label, setLabel] = useState('')
  const [checked, setChecked] = useState<(CheckedSheet & { key: string }) | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  async function run(key: string, f: () => Promise<void>) {
    setBusy(key)
    setErr(null)
    setOk(null)
    try { await f() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const parsed = parseSheetUrl(url)
  const key = parsed ? `${parsed.id}|${parsed.gid}|${format}` : ''
  const exists = !!parsed && sheets.some(s => s.id === parsed.id && s.gid === parsed.gid)
  const check = () => run('check', async () => {
    if (!parsed) throw new Error('Вставте посилання на аркуш Google-таблиці (https://docs.google.com/spreadsheets/d/…/edit#gid=…)')
    setChecked(null)
    const res = await callFn<CheckedSheet>('sync-sheets', { check_sheet: { ...parsed, format } })
    setChecked({ ...res, key })
  })
  const add = () => run('add', async () => {
    if (!parsed || !checked) return
    const source = newSource(format, sheets.map(s => s.source))
    await saveSheets([...sheets, { source, label: label.trim() || SHEET_FORMATS[format].label, ...parsed, format, active: true }])
    setOk('Таблицю додано. Нові рядки підтягнуться під час щоденної синхронізації о 9:00 або кнопкою «Синхронізувати з таблицями» у «Запусках».')
    setUrl('')
    setLabel('')
    setChecked(null)
  })
  const patch = (s: WorkSheet, p: Partial<WorkSheet>) => run('row' + s.source, () => saveSheets(sheets.map(x => (x.source === s.source ? { ...x, ...p } : x))))
  const remove = (s: WorkSheet) => {
    if (!confirm(`Прибрати таблицю «${s.label}» зі списку?\n\nВже імпортовані запуски лишаться, але нові рядки з неї більше не підтягуватимуться.`)) return
    run('row' + s.source, () => saveSheets(sheets.filter(x => x.source !== s.source)))
  }
  const years = (y: Record<string, number>) => Object.entries(y).sort().map(([k, n]) => `${k}: ${n}`).join(' · ')

  return (
    <section className="card set-section">
      <div className="set-head">
        <h3>Робочі таблиці <span className="muted">· {sheets.length}</span></h3>
        <p className="muted small">Google-таблиці, з яких щодня о 9:00 підтягуються нові запуски й доповнюються порожні поля. Правки, зроблені в застосунку, не перезаписуються. Таблиця має бути відкрита «Усі, хто має посилання — читач».</p>
      </div>

      {sheets.length === 0 ? (
        <p className="muted">Таблиць немає — запуски додаються лише вручну.</p>
      ) : (
        <ul className="set-list">
          {sheets.map((s, i) => (
            <li key={s.source} className={s.active ? '' : 'off'}>
              <span className="set-num" aria-hidden>{i + 1}</span>
              <div className="set-main">
                <input className="set-name" defaultValue={s.label} placeholder="Назва таблиці" aria-label={`Назва таблиці ${i + 1}`}
                  onBlur={e => { const v = e.target.value.trim(); if (v && v !== s.label) patch(s, { label: v }) }} />
                <div className="muted small set-meta">
                  {SHEET_FORMATS[s.format].label !== s.label && <span>{SHEET_FORMATS[s.format].label}</span>}
                  <span className="mono" title="Мітка запусків із цієї таблиці">{s.source}</span>
                  {!s.active && <span className="set-tag">вимкнено</span>}
                </div>
              </div>
              <div className="set-actions">
                <label className="set-toggle" title={s.active ? 'Вимкнути: не синхронізувати цю таблицю' : 'Увімкнути'}>
                  <input type="checkbox" checked={s.active} disabled={busy !== null} onChange={e => patch(s, { active: e.target.checked })} />
                  <span>Активна</span>
                </label>
                <a className="btn ghost icon-only" title="Відкрити таблицю" aria-label="Відкрити таблицю" href={sheetUrl(s)} target="_blank" rel="noreferrer"><Icon name="external" /></a>
                <button className="btn ghost icon-only danger" title="Прибрати зі списку" aria-label="Прибрати зі списку" disabled={busy !== null} onClick={() => remove(s)}><Icon name="trash" /></button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="set-add" onSubmit={e => { e.preventDefault(); if (checked && checked.key === key) add(); else check() }}>
        <h4>Додати таблицю</h4>
        <div className="set-add-row three">
          <input value={url} onChange={e => { setUrl(e.target.value); setChecked(null) }} placeholder="https://docs.google.com/spreadsheets/d/…/edit#gid=…" aria-label="Посилання на аркуш таблиці" inputMode="url" />
          <select value={format} onChange={e => { setFormat(e.target.value as SheetFormat); setChecked(null) }} aria-label="Формат таблиці">
            {(Object.keys(SHEET_FORMATS) as SheetFormat[]).map(f => <option key={f} value={f}>{SHEET_FORMATS[f].label}</option>)}
          </select>
          <button type="button" className="btn" disabled={!url.trim() || busy !== null || exists} onClick={check}>
            <Icon name="search" className={busy === 'check' ? 'spin' : undefined} />{busy === 'check' ? 'Читаю таблицю…' : 'Перевірити'}
          </button>
        </div>
        <p className="muted small">{SHEET_FORMATS[format].hint} Посилання — на потрібний аркуш (з #gid=…).</p>
        {exists && <p className="muted small">Цей аркуш уже є в списку.</p>}
        {checked && checked.key === key && (
          <div className="set-preview">
            <div>
              <b>Таблиця читається</b>
              <div className="muted small set-meta">
                <span>{checked.rows} запусків</span>
                {years(checked.years) && <span>за роками — {years(checked.years)}</span>}
                {(checked.paid > 0 || checked.invoiced > 0) && <span>оплачено {checked.paid} · рахунок {checked.invoiced}</span>}
                {checked.launched !== undefined && <span>групу Meta знайдено для {checked.adsets_matched} з {checked.launched} запущених</span>}
              </div>
              {checked.adsets_error && <p className="small warn-text">Групи Meta не прочитано: {checked.adsets_error}</p>}
              {!!checked.unmatched?.length && (
                <details className="small">
                  <summary className="muted">Без групи в підключених кабінетах (перші {checked.unmatched.length})</summary>
                  <ul className="set-unmatched">{checked.unmatched.map(n => <li key={n}>{n}</li>)}</ul>
                </details>
              )}
              {checked.last.length > 0 && (
                <p className="muted small">Останній рядок: №{checked.last[checked.last.length - 1].row_no} · {[checked.last[checked.last.length - 1].event_name, checked.last[checked.last.length - 1].city, checked.last[checked.last.length - 1].event_date].filter(Boolean).join(' · ')}</p>
              )}
              <input className="set-label" value={label} onChange={e => setLabel(e.target.value)} placeholder={`Назва (необов'язково), напр. «${SHEET_FORMATS[format].label}»`} aria-label="Назва таблиці" />
            </div>
            <button type="submit" className="btn primary" disabled={busy !== null}><Icon name="plus" />{busy === 'add' ? 'Додаю…' : 'Додати таблицю'}</button>
          </div>
        )}
        <p className="muted small">Перевірка читає таблицю на сервері, нічого не записуючи. Групи Meta для європейської таблиці шукаються за назвою в кабінетах зі списку вище.</p>
      </form>
      {err && <div className="notice err">{err}</div>}
      {ok && <div className="notice ok">{ok}</div>}
    </section>
  )
}

const PAY_CURRENCIES = ['EUR', 'PLN', 'USD', 'UAH']

function PaymentsSection() {
  const cfg = usePayments()
  const [rate, setRate] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  useEffect(() => { setRate(cfg.rate != null ? String(cfg.rate) : '') }, [cfg.rate])

  async function save(p: Partial<typeof cfg>, msg?: string) {
    setBusy(true)
    setErr(null)
    setOk(null)
    try {
      await savePayments({ ...cfg, ...p })
      if (msg) setOk(msg)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const saveRate = () => {
    const t = rate.trim().replace(',', '.')
    const v = t === '' ? null : Number(t)
    if (v !== null && (!Number.isFinite(v) || v < 0)) { setErr('Ставка — невід’ємне число, напр. 30'); return }
    if (v !== cfg.rate) save({ rate: v }, 'Ставку збережено. Вона діє для всіх запусків без власної ставки.')
  }

  return (
    <section className="card set-section">
      <div className="set-head">
        <h3>Оплата за запуски</h3>
        <p className="muted small">Облік оплати за кожен запуск: ставка, рахунок і дата оплати. Коли увімкнено, у «Запусках» з’являються колонка «Оплата», фільтр, підсумок «До оплати» і вікно рахунків.</p>
      </div>
      <div className="set-pay">
        <label className="set-toggle">
          <input type="checkbox" checked={cfg.enabled} disabled={busy} onChange={e => save({ enabled: e.target.checked }, e.target.checked ? 'Облік оплат увімкнено.' : 'Облік оплат вимкнено. Збережені дані оплат лишаються в базі.')} />
          <span>Вести облік оплат</span>
        </label>
        <label className="set-field">
          <span className="muted small">Ставка за запуск</span>
          <span className="set-rate">
            <input value={rate} inputMode="decimal" placeholder="напр. 30" disabled={busy} onChange={e => setRate(e.target.value)} onBlur={saveRate}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} aria-label="Ставка за запуск" />
            <select value={cfg.currency} disabled={busy} onChange={e => save({ currency: e.target.value }, 'Валюту оплат змінено. Суми не перераховуються — змініть ставку, якщо потрібно.')} aria-label="Валюта оплат">
              {PAY_CURRENCIES.map(c => <option key={c} value={c}>{c} · {CURRENCY_NAME[c] ?? c}</option>)}
            </select>
          </span>
        </label>
      </div>
      <p className="muted small">Ставку можна змінити для окремого запуску в його редакторі. Суми оплат завжди показуються у валюті оплат — перемикач валюти витрат на них не впливає.</p>
      {err && <div className="notice err">{err}</div>}
      {ok && <div className="notice ok">{ok}</div>}
    </section>
  )
}
