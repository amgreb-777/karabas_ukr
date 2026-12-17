import { useCallback, useEffect, useMemo, useState } from 'react'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import { Icon } from './Icon'

/** Суми абонплат — повні рахунки сервісу в USD за місяць; share — частка цього сайту в спільних витратах. */
type Config = {
  share: number; claude_sub: number; supabase: number; vercel: number; start: string
  /** Claude API, внесене вручну (індивідуальний акаунт Anthropic без Admin API): «YYYY-MM» → повна сума в USD */
  claude_api_manual?: Record<string, number>
}
type Status = { synced_at: string; claude: { state: 'ok' | 'no_key' | 'error'; error?: string; months?: number } }
type Tokens = { uncached: number; cache_write: number; cache_read: number; output: number; total: number; requests: number }
type Row = { month: string; service: Service; amount_usd: number; tokens: Tokens | null; source: string; synced_at: string }
type Service = 'claude_api' | 'claude_sub' | 'supabase' | 'vercel'

const DEFAULT: Config = { share: 0.5, claude_sub: 0, supabase: 25, vercel: 0, start: '2026-12' }
const SERVICES: { key: Service; label: string }[] = [
  { key: 'claude_api', label: 'Claude API' },
  { key: 'claude_sub', label: 'Підписка Claude' },
  { key: 'supabase', label: 'Supabase' },
  { key: 'vercel', label: 'Vercel' },
]
const SUB_FIELDS: { key: 'claude_sub' | 'supabase' | 'vercel'; label: string; hint: string }[] = [
  { key: 'claude_sub', label: 'Підписка Claude', hint: 'claude.ai Pro / Max / Team, $ на місяць' },
  { key: 'supabase', label: 'Supabase', hint: 'план організації, $ на місяць (зараз Pro — $25)' },
  { key: 'vercel', label: 'Vercel', hint: 'план, $ на місяць (Hobby — $0)' },
]

const usd = new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtUsd = (n: number) => usd.format(n)
const fmtTok = (n: number) => {
  if (n >= 1e9) return `${(n / 1e9).toLocaleString('uk-UA', { maximumFractionDigits: 2 })} млрд`
  if (n >= 1e6) return `${(n / 1e6).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} млн`
  if (n >= 1e3) return `${(n / 1e3).toLocaleString('uk-UA', { maximumFractionDigits: 0 })} тис.`
  return n.toLocaleString('uk-UA')
}
const monthName = (m: string) => {
  const s = new Date(m + 'T00:00:00Z').toLocaleDateString('uk-UA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return s.charAt(0).toUpperCase() + s.slice(1).replace(' р.', '')
}
const curMonth = () => new Date().toISOString().slice(0, 7)
const manualOf = (c: Config | null, m: string) => c?.claude_api_manual?.[m]
const num = (s: string) => {
  const v = Number(s.trim().replace(',', '.').replace(/\s/g, ''))
  return Number.isFinite(v) ? v : NaN
}

async function invoke(): Promise<Status> {
  const { data, error } = await supabase.functions.invoke('site-costs', { body: {} })
  if (error) {
    let msg = error.message
    if (error instanceof FunctionsHttpError) {
      try { msg = (await error.context.json()).error ?? msg } catch { /* ignore */ }
    }
    throw new Error(msg)
  }
  if (data?.ok === false) throw new Error(data.error ?? 'Не вдалося оновити')
  return data as Status
}

export default function SiteCostsSection() {
  const [cfg, setCfg] = useState<Config | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [c, r] = await Promise.all([
      supabase.from('workspace_config').select('key, value').in('key', ['site_costs', 'site_costs_status']),
      supabase.from('site_costs').select('month, service, amount_usd, tokens, source, synced_at').order('month', { ascending: false }),
    ])
    if (c.error) throw new Error(c.error.message)
    if (r.error) throw new Error(r.error.message)
    const byKey = Object.fromEntries((c.data ?? []).map(x => [x.key, x.value]))
    const conf: Config = { ...DEFAULT, ...(byKey.site_costs ?? {}) }
    setCfg(conf)
    setStatus(byKey.site_costs_status ?? null)
    setRows((r.data ?? []).map(x => ({ ...x, amount_usd: Number(x.amount_usd) })) as Row[])
    setForm({
      share: String(Math.round(conf.share * 1000) / 10),
      claude_sub: String(conf.claude_sub),
      supabase: String(conf.supabase),
      vercel: String(conf.vercel),
      start: conf.start,
      api_month: curMonth(),
      api_amount: manualOf(conf, curMonth()) != null ? String(manualOf(conf, curMonth())) : '',
    })
  }, [])
  useEffect(() => { load().catch(e => setErr((e as Error).message)) }, [load])

  async function run(key: string, f: () => Promise<void>) {
    setBusy(key)
    setErr(null)
    setOk(null)
    try { await f() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }

  const refresh = () => run('refresh', async () => {
    const st = await invoke()
    await load()
    if (st.claude.state === 'error') throw new Error(`Абонплати оновлено, але Claude API не вдалося: ${st.claude.error}`)
    setOk(st.claude.state === 'ok' ? 'Витрати оновлено: абонплати й токени Claude API.' : 'Абонплати оновлено. Токени Claude API не підключено — див. нижче.')
  })

  const save = () => run('save', async () => {
    if (!cfg) return
    const share = num(form.share ?? '') / 100
    if (!(share >= 0 && share <= 1)) throw new Error('Частка сайту — від 0 до 100 %')
    const next: Config = { ...cfg, share }
    for (const f of SUB_FIELDS) {
      const v = num(form[f.key] ?? '')
      if (!(v >= 0)) throw new Error(`${f.label}: вкажіть суму в $, напр. 25`)
      next[f.key] = v
    }
    if (!/^\d{4}-\d{2}$/.test(form.start ?? '')) throw new Error('Вкажіть місяць, з якого вести облік')
    next.start = form.start
    const { error } = await supabase.from('workspace_config').upsert({ key: 'site_costs', value: next, updated_at: new Date().toISOString() })
    if (error) throw new Error(error.message)
    setCfg(next)
    // Одразу перерахувати поточний місяць і дозаповнити минулі
    const st = await invoke()
    await load()
    setOk(`Збережено. Суми абонплат діють з поточного місяця; минулі місяці не змінюються.${st.claude.state === 'error' ? ` Claude API: ${st.claude.error}` : ''}`)
  })

  const saveManual = () => run('manual', async () => {
    if (!cfg) return
    const month = form.api_month ?? ''
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Claude API: виберіть місяць')
    if (month > curMonth()) throw new Error('Claude API: місяць ще не настав')
    const raw = (form.api_amount ?? '').trim()
    const manual = { ...(cfg.claude_api_manual ?? {}) }
    if (raw === '') delete manual[month]
    else {
      const v = num(raw)
      if (!(v >= 0)) throw new Error('Claude API: вкажіть суму в $, напр. 12.40')
      manual[month] = Math.round(v * 100) / 100
    }
    const next: Config = { ...cfg, claude_api_manual: manual }
    const { error } = await supabase.from('workspace_config').upsert({ key: 'site_costs', value: next, updated_at: new Date().toISOString() })
    if (error) throw new Error(error.message)
    setCfg(next)
    setOk(raw === '' ? `Claude API за ${monthName(month + '-01').toLowerCase()} прибрано.` : `Claude API за ${monthName(month + '-01').toLowerCase()} збережено: ${fmtUsd(manual[month])}.`)
  })

  const months = useMemo(() => {
    const map = new Map<string, Partial<Record<Service, Row>>>()
    for (const r of rows ?? []) {
      const m = map.get(r.month) ?? {}
      m[r.service] = r
      map.set(r.month, m)
    }
    // Ручні суми Claude API — там, де немає даних з Anthropic
    for (const [ym, amount] of Object.entries(cfg?.claude_api_manual ?? {})) {
      const month = ym + '-01'
      const m = map.get(month) ?? {}
      if (!m.claude_api) m.claude_api = { month, service: 'claude_api', amount_usd: amount, tokens: null, source: 'manual', synced_at: '' }
      map.set(month, m)
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [rows, cfg])

  const share = cfg?.share ?? DEFAULT.share
  const totals = useMemo(() => {
    const t: Record<Service, number> = { claude_api: 0, claude_sub: 0, supabase: 0, vercel: 0 }
    let tokens = 0, hasTokens = false
    for (const [, m] of months) {
      for (const s of SERVICES) t[s.key] += (m[s.key]?.amount_usd ?? 0) * share
      tokens += m.claude_api?.tokens?.total ?? 0
      if (m.claude_api?.tokens) hasTokens = true
    }
    return { ...t, all: Object.values(t).reduce((a, b) => a + b, 0), tokens, hasTokens }
  }, [months, share])

  // Поки дані не завантажились, стан Claude невідомий: не показувати ні «не підключено», ні ручне внесення
  const loaded = rows !== null
  const claudeState = status?.claude.state ?? 'no_key'
  const dirty = !!cfg && (
    form.share !== String(Math.round(cfg.share * 1000) / 10) || form.start !== cfg.start ||
    SUB_FIELDS.some(f => form[f.key] !== String(cfg[f.key]))
  )
  const savedManual = manualOf(cfg, form.api_month ?? '')
  const manualDirty = !!cfg && (form.api_amount ?? '').trim() !== (savedManual != null ? String(savedManual) : '')

  return (
    <section className="card set-section">
      <div className="set-head">
        <h3>Витрати на роботу сайту</h3>
        <p className="muted small">
          Скільки коштує робота цього сайту по місяцях: Claude API (вручну або автоматично з Anthropic), абонплати Claude, Supabase і Vercel.
          Спільні для обох сайтів витрати діляться за часткою цього сайту. Усі суми — у доларах.
        </p>
      </div>

      <div className="sc-status">
        <span className={'sc-dot ' + (!loaded ? 'off' : claudeState === 'ok' ? 'good' : claudeState === 'error' ? 'bad' : 'off')} aria-hidden />
        <div>
          <strong>Токени Claude API: {!loaded ? 'перевірка…' : claudeState === 'ok' ? 'підключено' : claudeState === 'error' ? 'помилка' : 'не підключено'}</strong>
          {loaded && claudeState === 'no_key' && (
            <p className="muted small">
              Індивідуальний акаунт Anthropic не віддає токени через API, тому суму Claude API за місяць вносьте вручну нижче — її видно в Claude Console → Usage / Cost.
              Якщо акаунт стане організацією, додайте Admin API key («sk-ant-admin…») у Supabase → Edge Functions → Secrets під назвою <code>ANTHROPIC_ADMIN_KEY</code> — тоді токени й суми підтягуватимуться самі.
            </p>
          )}
          {loaded && claudeState === 'error' && <p className="muted small">{status?.claude.error}</p>}
          {status?.synced_at && (
            <p className="muted small">Оновлено {new Date(status.synced_at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · далі щодня о 9:11</p>
          )}
        </div>
        <button className="btn small" disabled={!!busy} onClick={refresh}>
          <Icon name="refresh" size={16} /> {busy === 'refresh' ? 'Оновлення…' : 'Оновити'}
        </button>
      </div>

      <div className="sc-form">
        <label className="set-field">
          <span className="muted small">Частка цього сайту, %</span>
          <input inputMode="decimal" value={form.share ?? ''} disabled={!!busy} onChange={e => setForm({ ...form, share: e.target.value })} />
        </label>
        {SUB_FIELDS.map(f => (
          <label className="set-field" key={f.key} title={f.hint}>
            <span className="muted small">{f.label}, $/міс</span>
            <input inputMode="decimal" value={form[f.key] ?? ''} disabled={!!busy} onChange={e => setForm({ ...form, [f.key]: e.target.value })} aria-describedby={'sc-hint-' + f.key} />
            <span className="muted small" id={'sc-hint-' + f.key}>{f.hint}</span>
          </label>
        ))}
        <label className="set-field">
          <span className="muted small">Облік з місяця</span>
          <input type="month" value={form.start ?? ''} disabled={!!busy} onChange={e => setForm({ ...form, start: e.target.value })} />
        </label>
        <div className="sc-save">
          <button className="btn primary small" disabled={!!busy || !dirty} onClick={save}>{busy === 'save' ? 'Збереження…' : 'Зберегти'}</button>
        </div>
      </div>

      {loaded && claudeState !== 'ok' && (
        <div className="sc-form sc-manual">
          <div className="sc-manual-head">
            <strong>Claude API вручну</strong>
            <span className="muted small">Повна сума за місяць з Claude Console → Usage / Cost; частку сайту застосуємо самі. Порожнє поле — прибрати суму.</span>
          </div>
          <label className="set-field">
            <span className="muted small">Місяць</span>
            <input type="month" max={curMonth()} value={form.api_month ?? ''} disabled={!!busy} onChange={e => {
              const m = e.target.value
              const v = manualOf(cfg, m)
              setForm({ ...form, api_month: m, api_amount: v != null ? String(v) : '' })
            }} />
          </label>
          <label className="set-field">
            <span className="muted small">Claude API за місяць, $</span>
            <input inputMode="decimal" placeholder="напр. 12.40" value={form.api_amount ?? ''} disabled={!!busy} onChange={e => setForm({ ...form, api_amount: e.target.value })} />
          </label>
          <div className="sc-save">
            <button className="btn primary small" disabled={!!busy || !manualDirty} onClick={saveManual}>{busy === 'manual' ? 'Збереження…' : 'Внести'}</button>
          </div>
        </div>
      )}

      {err && <div className="notice err">{err}</div>}
      {ok && <div className="notice ok">{ok}</div>}

      {rows === null ? <p className="muted small">Завантаження…</p> : months.length === 0 ? (
        <p className="muted small">Ще немає даних. Натисніть «Оновити» — абонплати з’являться одразу; суму Claude API внесіть вручну вище.</p>
      ) : (
        <div className="sc-wrap">
          <table className="sc-table">
            <thead>
              <tr>
                <th>Місяць</th>
                <th className="num" title="Токени Claude API всієї організації Anthropic: без кешу / запис у кеш / читання з кешу / вихід">Токени Claude</th>
                {SERVICES.map(s => <th key={s.key} className="num">{s.label}</th>)}
                <th className="num">Разом для сайту</th>
              </tr>
            </thead>
            <tbody>
              {months.map(([month, m]) => {
                const t = m.claude_api?.tokens
                const sum = SERVICES.reduce((a, s) => a + (m[s.key]?.amount_usd ?? 0) * share, 0)
                return (
                  <tr key={month}>
                    <td>{monthName(month)}</td>
                    <td className="num" title={t ? `без кешу ${t.uncached.toLocaleString('uk-UA')} · запис у кеш ${t.cache_write.toLocaleString('uk-UA')} · з кешу ${t.cache_read.toLocaleString('uk-UA')} · вихід ${t.output.toLocaleString('uk-UA')} · запитів ${t.requests.toLocaleString('uk-UA')}` : undefined}>
                      {t && t.total > 0
                        ? <>{fmtTok(t.total)}<span className="muted small sc-sub">вхід {fmtTok(t.uncached + t.cache_write + t.cache_read)} · вихід {fmtTok(t.output)}</span></>
                        : t ? '0' : <span className="muted">—</span>}
                    </td>
                    {SERVICES.map(s => {
                      const r = m[s.key]
                      return (
                        <td key={s.key} className="num" title={r ? `Усього ${fmtUsd(r.amount_usd)}, частка сайту ${Math.round(share * 100)} %${r.source === 'manual' ? ' · внесено вручну' : ''}` : undefined}>
                          {r ? fmtUsd(r.amount_usd * share) : <span className="muted">—</span>}
                        </td>
                      )
                    })}
                    <td className="num"><strong>{fmtUsd(sum)}</strong></td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Разом</th>
                <th className="num">{totals.hasTokens ? fmtTok(totals.tokens) : '—'}</th>
                {SERVICES.map(s => <th key={s.key} className="num">{fmtUsd(totals[s.key])}</th>)}
                <th className="num">{fmtUsd(totals.all)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="muted small">
        Суми — частка цього сайту ({Math.round(share * 100)} %) від рахунку сервісу; наведіть на суму, щоб побачити повну. Токени — по всій організації Anthropic.
        Дані Anthropic з’являються із затримкою до доби; точні суми — у рахунках сервісів.
      </p>
    </section>
  )
}
