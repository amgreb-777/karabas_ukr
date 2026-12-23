import { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { BarList, ColumnChart } from '../components/Charts'
import Sparkline from '../components/Sparkline'
import { fmtDate, fmtDateTime, fmtNum, launchNo } from '../lib/format'
import { kyivDay } from '../lib/accountSpend'
import { convert, loadRates, ratesLoaded, useMoneyVersion } from '../lib/money'

/** Розділ «Аналітика»: дані Google Analytics 4 сайту Karabas (таблиці ga4_*), зведені функцією ga4_dashboard.
 *  Суми — у валюті ресурсу GA4 (гривні); витрати Meta для окупності перераховуються в гривні за курсом НБУ. */

type Totals = {
  sessions: number; users: number; new_users: number; engaged: number; engagement_sec: number
  purchases: number; items: number; revenue: number; days: number
}
type Row = { name: string; sessions?: number; engaged?: number; purchases?: number; revenue?: number }
type LaunchRow = {
  id: number; sessions: number; engaged: number; purchases: number; revenue: number; camps: number; spend: number | null; currency: string | null
  row_no: number; source: string; event_name: string | null; city: string | null; event_date: string | null; campaign_type: string | null
}
type Report = {
  from: string; to: string; prev_from: string; prev_to: string
  range: { min: string | null; max: string | null; synced_at: string | null }
  totals: Totals; prev: Totals
  daily: { date: string; sessions: number; purchases: number; revenue: number }[]
  channels: Row[]; sources: Row[]; campaigns: Row[]
  meta_placements: Row[]
  meta_totals: { sessions: number; purchases: number; revenue: number; campaigns: number }
  meta_matched: { campaigns: number; all: number; sessions: number }
  launches: LaunchRow[]
  funnel: Record<string, number>
  devices: Row[]; audience: Row[]; cities: Row[]
  items: { name: string; brand: string | null; views: number; tickets: number; revenue: number }[]
  landing: Row[]
  hourly: { hour: number; sessions: number; purchases: number; revenue: number }[]
  demo: { age: string; gender: string; users: number; purchases: number; revenue: number }[]
  months: { month: string; users: number; purchasers: number; first_time: number; purchases: number; revenue: number }[]
}

const PARTS = ['overview', 'launches', 'content', 'audience']
const DAY = 86_400_000
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`
const monthStart = (iso: string) => iso.slice(0, 8) + '01'
const monthEnd = (iso: string) => addDays(addDays(monthStart(iso), 32).slice(0, 8) + '01', -1)

type Preset = '7' | '30' | 'month' | 'prev-month' | '90' | 'custom'
const PRESETS: { id: Preset; label: string }[] = [
  { id: '7', label: '7 днів' },
  { id: '30', label: '30 днів' },
  { id: 'month', label: 'Цей місяць' },
  { id: 'prev-month', label: 'Минулий місяць' },
  { id: '90', label: '90 днів' },
]
/** Період до вчора включно (GA4 за сьогодні ще неповний), але не далі останнього дня з даними:
 *  до ранкової синхронізації вчорашнього дня в базі ще немає, і порівняння було б хибним. */
function presetRange(p: Preset, last?: string | null): [string, string] {
  const y = last && last < kyivDay(-1) ? last : kyivDay(-1)
  if (p === '7') return [addDays(y, -6), y]
  if (p === '30') return [addDays(y, -29), y]
  if (p === '90') return [addDays(y, -89), y]
  if (p === 'month') return [monthStart(y), y]
  const prev = addDays(monthStart(y), -1)
  return [monthStart(prev), monthEnd(prev)]
}

const NUM2 = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const uah = (n: number) => `${fmtNum(Math.round(n))} ₴`
const uahShort = (n: number) => (Math.abs(n) >= 1e6 ? `${NUM2.format(n / 1e6)} млн ₴` : Math.abs(n) >= 1e4 ? `${fmtNum(Math.round(n / 1e3))} тис ₴` : uah(n))
const pct = (a: number, b: number, digits = 1) => (b ? `${((a / b) * 100).toFixed(digits).replace('.', ',')}%` : '—')
const ratio = (a: number, b: number) => (b ? a / b : 0)
function delta(cur: number, prev: number) {
  if (!prev) return null
  const d = (cur - prev) / prev
  return { text: `${d >= 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(Math.abs(d) < 0.1 ? 1 : 0).replace('.', ',')}%`, up: d >= 0 }
}
const dur = (sec: number) => {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60)
  return m ? `${m} хв ${s} с` : `${s} с`
}

const CHANNEL: Record<string, string> = {
  'Paid Social': 'Платні соцмережі', 'Paid Search': 'Платний пошук', 'Organic Search': 'Пошук (органіка)', Direct: 'Прямі заходи',
  'Cross-network': 'Кілька мереж Google (PMax)', 'Organic Social': 'Соцмережі (органіка)', Referral: 'Сайти-партнери', Unassigned: 'Без каналу',
  'Paid Other': 'Інша платна реклама', SMS: 'SMS', Email: 'Email', 'AI Assistant': 'ШІ-асистенти', Display: 'Медійна реклама',
  'Paid Video': 'Відео (платне)', 'Organic Video': 'Відео (органіка)', 'Mobile Push Notifications': 'Push-сповіщення',
  'Organic Shopping': 'Покупки (органіка)', 'Paid Shopping': 'Покупки (платні)', Affiliates: 'Партнерські програми',
}
const DEVICE: Record<string, string> = { mobile: 'Телефон', desktop: "Комп'ютер", tablet: 'Планшет', 'smart tv': 'Smart TV' }
const AUDIENCE: Record<string, string> = { new: 'Нові', returning: 'Повторні', '(not set)': 'Не визначено' }
const PLACEMENT: Record<string, string> = { fb: 'Facebook', ig: 'Instagram', an: 'Audience Network', th: 'Threads' }
const placementName = (n: string) => {
  const [src, med] = n.split(' / ')
  const p = PLACEMENT[src === 'target' ? med : src]
  return p ? `${p} · ${n}` : n
}
const FUNNEL: { id: string; label: string }[] = [
  { id: 'view_item_list', label: 'Перегляд афіші' },
  { id: 'view_item', label: 'Сторінка події' },
  { id: 'begin_checkout', label: 'Початок оформлення' },
  { id: 'add_payment_info', label: 'Перехід до оплати' },
  { id: 'purchase', label: 'Покупка' },
]

export default function Analytics() {
  const [preset, setPreset] = useState<Preset>('30')
  const [range, setRange] = useState<[string, string]>(() => presetRange('30'))
  /** Дані кожної частини окремо: розділ з'являється, щойно готова його частина */
  const [parts, setParts] = useState<Record<string, Partial<Report>>>({})
  const [status, setStatus] = useState<Record<string, string>>({})
  const [reloadKey, setReloadKey] = useState(0)
  const [allLaunches, setAllLaunches] = useState(false)
  useMoneyVersion()

  useEffect(() => { loadRates().catch(() => {}) }, [])
  useEffect(() => {
    let alive = true
    setStatus(Object.fromEntries(PARTS.map(x => [x, 'loading'])))
    // Чотири частини паралельно. На «холодному» кеші бази перший запит буває повільним —
    // тоді повторюємо (до 3 спроб), повторний іде вже з кешу.
    for (const p_part of PARTS) {
      ;(async () => {
        let msg = ''
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt) await new Promise(r => setTimeout(r, 400 * attempt))
          const { data, error: e } = await supabase.rpc('ga4_dashboard', { p_from: range[0], p_to: range[1], p_part })
          if (!alive) return
          if (!e) {
            const clean = Object.fromEntries(Object.entries((data ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null)) as Partial<Report>
            setParts(prev => ({ ...prev, [p_part]: clean }))
            setStatus(prev => ({ ...prev, [p_part]: 'ok' }))
            return
          }
          msg = e.message
          if (!/timeout/i.test(msg)) break
        }
        setStatus(prev => ({ ...prev, [p_part]: /timeout/i.test(msg) ? 'База зараз перевантажена — спробуйте ще раз за хвилину' : msg }))
      })()
    }
    return () => { alive = false }
  }, [range[0], range[1], reloadKey])
  const loading = Object.values(status).some(v => v === 'loading')
  const rep = (parts.overview ? Object.assign({}, ...PARTS.map(x => parts[x] ?? {})) : null) as Report | null
  // Останній день із даними GA4; якщо вчорашнього ще немає — зсуваємо готовий період на день раніше
  const lastDay = rep?.range.max ?? null
  useEffect(() => {
    if (!lastDay || preset === 'custom') return
    const next = presetRange(preset, lastDay)
    if (next[0] !== range[0] || next[1] !== range[1]) setRange(next)
  }, [lastDay, preset])
  /** Розділ частини: дані — або заглушка «завантаження» / помилка з кнопкою повтору. */
  const wait = (part: string, title: string, render: () => React.ReactNode) => {
    const st = status[part]
    if (parts[part] && st !== 'loading' && st !== 'ok' && st) return failCard(title, st)
    if (parts[part]) return render()
    if (st && st !== 'loading') return failCard(title, st)
    return (
      <section className="card an-wait" aria-busy="true">
        <div className="card-head"><h3>{title}</h3></div>
        <div className="splash inline"><div className="spinner" /></div>
      </section>
    )
  }
  const failCard = (title: string, msg: string) => (
    <section className="card an-wait">
      <div className="card-head"><h3>{title}</h3></div>
      <p className="muted">Не вдалося завантажити: {msg}</p>
      <button className="btn small" onClick={() => setReloadKey(k => k + 1)}>Спробувати ще</button>
    </section>
  )

  const pick = (p: Preset) => { setPreset(p); if (p !== 'custom') setRange(presetRange(p, lastDay)) }
  const setFrom = (v: string) => { if (v) { setPreset('custom'); setRange(([, b]) => [v, v > b ? v : b]) } }
  const setTo = (v: string) => { if (v) { setPreset('custom'); setRange(([a]) => [v < a ? v : a, v]) } }

  /** Витрати Meta в гривнях (за курсом НБУ на останній день періоду) — для окупності. */
  const spendUah = (r: LaunchRow) => (r.spend == null ? null : r.currency === 'UAH' ? r.spend : ratesLoaded() ? convert(r.spend, r.currency ?? 'USD', rep?.to, 'UAH') : null)

  const ovErr = !parts.overview && status.overview && status.overview !== 'loading' ? status.overview : null

  const t = rep?.totals
  const p = rep?.prev
  const noData = rep && !t?.sessions
  const head = (
    <div className="page-head">
      <div>
        <h1>Аналітика сайту</h1>
        <p className="muted">
          Google Analytics 4 · продажі квитків на сайті Karabas: трафік, канали, реклама Meta, воронка, події та аудиторія
        </p>
        {rep?.range.max && (
          <p className="muted small">
            Дані GA4 є з {fmtDate(rep.range.min)} по {fmtDate(rep.range.max)}
            {rep.range.synced_at && <> · оновлено {fmtDateTime(rep.range.synced_at)}</>}
          </p>
        )}
      </div>
      <div className="an-period">
        <div className="seg" role="group" aria-label="Період">
          {PRESETS.map(x => (
            <button key={x.id} className={preset === x.id ? 'on' : ''} onClick={() => pick(x.id)}>{x.label}</button>
          ))}
        </div>
        <div className="an-dates">
          <input type="date" aria-label="Початок періоду" value={range[0]} max={range[1]} onChange={e => setFrom(e.target.value)} />
          <span className="muted">—</span>
          <input type="date" aria-label="Кінець періоду" value={range[1]} onChange={e => setTo(e.target.value)} />
        </div>
      </div>
    </div>
  )

  if (!rep) return (
    <div className="page analytics">
      {head}
      {ovErr ? (
        <div className="empty-state card"><h2>Не вдалося завантажити аналітику</h2><p>{ovErr}</p><button className="btn" onClick={() => setReloadKey(k => k + 1)}>Спробувати ще</button></div>
      ) : <div className="splash inline"><div className="spinner" /></div>}
    </div>
  )

  const prevLabel = `${fmtDate(rep.prev_from, true)}–${fmtDate(rep.prev_to, true)}`
  // Порівнюємо лише з повним попереднім періодом: поки історія GA4 довантажується, частковий дає хибний приріст
  const prevFull = !!p && p.days >= t!.days && t!.days > 0
  const kpi = (label: string, value: string, cur: number, prev: number | undefined, sub?: string, invert = false, spark?: number[]) => {
    const d = prev !== undefined && prevFull ? delta(cur, prev) : null
    return (
      <div className="kpi card">
        <span className="kpi-label">{label}</span>
        <span className="kpi-value" title={value}>{value}</span>
        {prev !== undefined && (
          <span className="kpi-sub">
            {d ? <><b className={'an-delta ' + (d.up !== invert ? 'up' : 'down')}>{d.text}</b> до {prevLabel}</> : `за ${prevLabel} немає повних даних`}
          </span>
        )}
        {sub && <span className="kpi-sub">{sub}</span>}
        {spark && <Sparkline values={spark} kind={label === 'Сесії' || label === 'Покупки' ? 'bars' : 'line'} />}
      </div>
    )
  }
  const dly = (f: (d: Report['daily'][number]) => number) => rep.daily.map(f)

  const launchTotals = () => rep.launches.reduce((s, r) => {
    const u = spendUah(r)
    return { s: s.s + r.sessions, p: s.p + r.purchases, r: s.r + r.revenue, sp: s.sp + (u ?? 0), spAny: s.spAny || u != null }
  }, { s: 0, p: 0, r: 0, sp: 0, spAny: false })

  return (
    <div className={'page analytics' + (loading ? ' is-loading' : '')}>
      {head}

      {noData ? (
        <div className="card empty-filter" role="status">
          <b>За {fmtDate(rep.from)} – {fmtDate(rep.to)} даних GA4 немає</b>
          <span className="muted">Оберіть період у межах {fmtDate(rep.range.min)} – {fmtDate(rep.range.max)}.</span>
        </div>
      ) : (
        <>
          <section className="kpis an-kpis">
            {kpi('Дохід', uahShort(t!.revenue), t!.revenue, p?.revenue, undefined, false, dly(d => Number(d.revenue)))}
            {kpi('Покупки', fmtNum(t!.purchases), t!.purchases, p?.purchases, undefined, false, dly(d => Number(d.purchases)))}
            {kpi('Квитки', fmtNum(t!.items), t!.items, p?.items)}
            {kpi('Середній чек', uah(ratio(t!.revenue, t!.purchases)), ratio(t!.revenue, t!.purchases), ratio(p?.revenue ?? 0, p?.purchases ?? 0), undefined, false, dly(d => ratio(Number(d.revenue), Number(d.purchases))))}
            {kpi('Сесії', fmtNum(t!.sessions), t!.sessions, p?.sessions, undefined, false, dly(d => Number(d.sessions)))}
            {kpi('Нові користувачі', fmtNum(t!.new_users), t!.new_users, p?.new_users)}
            {kpi('Конверсія в покупку', pct(t!.purchases, t!.sessions, 2), ratio(t!.purchases, t!.sessions), ratio(p?.purchases ?? 0, p?.sessions ?? 0), 'покупок на 100 сесій', false, dly(d => ratio(Number(d.purchases), Number(d.sessions))))}
            {kpi('Залучені сесії', pct(t!.engaged, t!.sessions), ratio(t!.engaged, t!.sessions), ratio(p?.engaged ?? 0, p?.sessions ?? 0), `${dur(ratio(t!.engagement_sec, t!.engaged))} у середньому`)}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>Дохід по днях, тис ₴</h3>
              <span className="muted small">{fmtDate(rep.from)} – {fmtDate(rep.to)} · нижче — покупки за день</span>
            </div>
            <ColumnChart
              ariaLabel="Дохід по днях"
              data={rep.daily.map(d => ({ key: d.date, label: dm(d.date), value: Number(d.revenue) / 1000, hint: `${fmtDate(d.date)} · ${fmtNum(d.sessions)} сесій` }))}
              format={n => `${fmtNum(n)} тис ₴`}
              secondary={{ label: 'Покупки', values: rep.daily.map(d => Number(d.purchases)), format: n => fmtNum(n) }}
            />
          </section>

          <h2 className="section-title">Реклама Meta</h2>
          {wait('launches', 'Запуски Meta за даними GA4', () => {
            const metaShare = ratio(rep.meta_totals.revenue, t!.revenue)
            const shownLaunches = allLaunches ? rep.launches : rep.launches.slice(0, 25)
            const lt = launchTotals()
            return <>
          <section className="kpis an-kpis">
            {kpi('Сесії з Meta', fmtNum(rep.meta_totals.sessions), rep.meta_totals.sessions, undefined, `${pct(rep.meta_totals.sessions, t!.sessions)} усіх сесій`)}
            {kpi('Покупки з Meta', fmtNum(rep.meta_totals.purchases), rep.meta_totals.purchases, undefined, `конверсія ${pct(rep.meta_totals.purchases, rep.meta_totals.sessions, 2)}`)}
            {kpi('Дохід з Meta', uahShort(rep.meta_totals.revenue), rep.meta_totals.revenue, undefined, `${pct(metaShare, 1)} усього доходу`)}
            {kpi('ROAS Meta за GA4', lt.sp ? NUM2.format(lt.r / lt.sp) + '×' : '—', lt.sp ? lt.r / lt.sp : 0, undefined,
              lt.sp ? `дохід GA4 ${uahShort(lt.r)} / витрати Meta ${uahShort(lt.sp)} · ${fmtNum(rep.meta_matched.campaigns)} з ${fmtNum(rep.meta_matched.all)} кампаній прив'язано до запусків` : `${fmtNum(rep.meta_matched.campaigns)} з ${fmtNum(rep.meta_matched.all)} кампаній прив'язано до запусків`)}
          </section>
          <p className="muted small an-note">
            Останній дотик за даними GA4 (utm_source target, fb, ig, an, th або канал Paid Social). Покупки, що відбулися після
            кількох переходів, GA4 зараховує останньому джерелу, тому дохід з Meta зазвичай нижчий, ніж у звітах Ads Manager.
          </p>

          <section className="card">
            <div className="card-head">
              <h3>Запуски Meta за даними GA4</h3>
              <span className="muted small">
                {fmtNum(rep.launches.length)} запусків · utm_campaign «Тип / Місто / Дата / Подія» збігається з назвою запуску · витрати Meta за ті самі дні
              </span>
            </div>
            {rep.launches.length ? (
              <div className="bw-scroll">
                <table className="bw-table an-table">
                  <thead>
                    <tr>
                      <th className="bw-type">Запуск</th>
                      <th>Сесії</th><th>Покупки</th><th>Конверсія</th><th>Дохід</th><th>Витрати Meta</th><th title="Дохід за GA4 / витрати Meta">ROAS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownLaunches.map(r => {
                      const sp = spendUah(r)
                      const roas = sp ? r.revenue / sp : null
                      return (
                        <tr key={r.id}>
                          <td className="bw-type">
                            <a href={`#launch/${r.id}`} className="an-launch">
                              <span className="muted small">№{launchNo(r)}</span> {r.event_name ?? 'Запуск'}
                            </a>
                            <span className="muted small an-sub">{[r.city, r.event_date ? fmtDate(r.event_date) : null, r.campaign_type].filter(Boolean).join(' · ')}</span>
                          </td>
                          <td>{fmtNum(r.sessions)}</td>
                          <td>{fmtNum(r.purchases)}</td>
                          <td>{pct(r.purchases, r.sessions, 2)}</td>
                          <td>{uah(r.revenue)}</td>
                          <td>{sp == null ? <span className="muted">—</span> : uah(sp)}</td>
                          <td className={roas == null ? '' : roas >= 1 ? 'an-good' : 'an-bad'}>{roas == null ? '—' : NUM2.format(roas)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th className="bw-type">Разом</th>
                      <th>{fmtNum(lt.s)}</th><th>{fmtNum(lt.p)}</th><th>{pct(lt.p, lt.s, 2)}</th><th>{uah(lt.r)}</th>
                      <th>{lt.spAny ? uah(lt.sp) : '—'}</th><th>{lt.sp ? NUM2.format(lt.r / lt.sp) : '—'}</th>
                    </tr>
                  </tfoot>
                </table>
                {rep.launches.length > 25 && (
                  <button className="btn ghost small an-more" onClick={() => setAllLaunches(v => !v)}>
                    {allLaunches ? 'Згорнути' : `Показати всі ${fmtNum(rep.launches.length)}`}
                  </button>
                )}
              </div>
            ) : (
              <p className="muted">За цей період немає кампаній Meta, назви яких збігаються із запусками.</p>
            )}
          </section>
            </>
          })}

          <section className="grid-2 an-pair">
            {wait('launches', 'Майданчики Meta', () => (
            <div className="card">
              <div className="card-head"><h3>Майданчики Meta</h3><span className="muted small">utm_source / utm_medium</span></div>
              <RowTable rows={rep.meta_placements.map(r => ({ ...r, name: placementName(r.name) }))} total={rep.meta_totals.sessions} />
            </div>
            ))}
            {wait('audience', 'Воронка покупки', () => {
              const funnelTop = FUNNEL.map(f => rep.funnel[f.id] ?? 0)
              return (
            <div className="card">
              <div className="card-head"><h3>Воронка покупки</h3><span className="muted small">кількість подій GA4 · від попереднього кроку</span></div>
              <ul className="an-funnel">
                {FUNNEL.map((f, i) => (
                  <li key={f.id}>
                    <span className="an-f-label">{f.label}</span>
                    <span className="an-f-track"><span style={{ width: `${(funnelTop[i] / Math.max(1, funnelTop[0])) * 100}%` }} /></span>
                    <span className="an-f-value">{fmtNum(funnelTop[i])}</span>
                    <span className="an-f-step muted small">{i ? pct(funnelTop[i], funnelTop[i - 1]) : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
              )
            })}
          </section>

          <h2 className="section-title">Звідки приходять покупці</h2>
          <section className="card">
            <div className="card-head"><h3>Канали</h3><span className="muted small">групування каналів GA4</span></div>
            <RowTable rows={rep.channels.map(r => ({ ...r, name: CHANNEL[r.name] ?? r.name }))} total={t!.sessions} totalRevenue={t!.revenue} />
          </section>
          <section className="grid-2 an-pair">
            <div className="card">
              <div className="card-head"><h3>Джерела</h3><span className="muted small">топ-15 за доходом</span></div>
              <RowTable rows={rep.sources} total={t!.sessions} compact />
            </div>
            <div className="card">
              <div className="card-head"><h3>Кампанії</h3><span className="muted small">топ-15 за доходом, усі джерела</span></div>
              <RowTable rows={rep.campaigns} total={t!.sessions} compact />
            </div>
          </section>

          <h2 className="section-title">Події та сторінки</h2>
          {wait('content', 'Події з найбільшим доходом', () => <>
          <section className="card">
            <div className="card-head"><h3>Події з найбільшим доходом</h3><span className="muted small">топ-20 · товари GA4</span></div>
            <div className="bw-scroll">
              <table className="bw-table an-table">
                <thead><tr><th className="bw-type">Подія</th><th>Перегляди</th><th>Квитки</th><th>Квитків на 100 переглядів</th><th>Дохід</th></tr></thead>
                <tbody>
                  {rep.items.map(i => (
                    <tr key={i.name}>
                      <td className="bw-type">{i.name}{i.brand && <span className="muted small an-sub">{i.brand}</span>}</td>
                      <td>{fmtNum(i.views)}</td><td>{fmtNum(i.tickets)}</td><td>{i.views ? NUM2.format((i.tickets / i.views) * 100) : '—'}</td><td>{uah(i.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="card">
            <div className="card-head"><h3>Сторінки входу</h3><span className="muted small">топ-15 за сесіями</span></div>
            <RowTable rows={rep.landing} total={t!.sessions} compact />
          </section>
          </>)}

          <h2 className="section-title">Аудиторія</h2>
          {wait('audience', 'Міста й пристрої', () => {
            const demoAges = [...new Set(rep.demo.map(d => d.age))].filter(a => a !== 'unknown').sort()
            const demoBy = (age: string, g: string) => rep.demo.find(d => d.age === age && d.gender === g)
            const demoTotal = rep.demo.filter(d => d.age !== 'unknown' && d.gender !== 'unknown').reduce((s, d) => s + Number(d.revenue), 0)
            return <>
          <section className="grid-2 an-pair">
            <div className="card">
              <div className="card-head"><h3>Міста</h3><span className="muted small">топ-15 за доходом</span></div>
              <BarList data={rep.cities.map(c => ({ key: c.name, label: c.name === '(not set)' ? 'Не визначено' : c.name, value: Number(c.revenue), hint: `${fmtNum(c.sessions)} сесій · ${fmtNum(c.purchases)} покупок` }))} format={uahShort} />
            </div>
            <div className="card">
              <div className="card-head"><h3>Пристрої</h3></div>
              <RowTable rows={rep.devices.map(r => ({ ...r, name: DEVICE[r.name] ?? r.name }))} total={t!.sessions} totalRevenue={t!.revenue} compact />
              <div className="card-head an-sub-head"><h3>Нові й повторні відвідувачі</h3></div>
              <RowTable rows={rep.audience.map(r => ({ ...r, name: AUDIENCE[r.name] ?? r.name }))} total={t!.sessions} totalRevenue={t!.revenue} compact />
            </div>
          </section>
          <section className="grid-2">
            <div className="card">
              <div className="card-head"><h3>Покупки за годинами</h3><span className="muted small">за київським часом ресурсу GA4</span></div>
              <ColumnChart
                ariaLabel="Покупки за годинами доби"
                height={200}
                data={rep.hourly.map(h => ({ key: String(h.hour), label: String(h.hour), value: Number(h.purchases), hint: `${h.hour}:00–${h.hour}:59 · ${fmtNum(h.sessions)} сесій · ${uahShort(Number(h.revenue))}` }))}
                format={n => fmtNum(n)}
              />
            </div>
            <div className="card">
              <div className="card-head">
                <h3>Вік і стать покупців</h3>
                <span className="muted small">за місяцями періоду · {pct(demoTotal, rep.demo.reduce((s, d) => s + Number(d.revenue), 0), 0)} доходу з відомими віком і статтю</span>
              </div>
              {demoAges.length ? (
                <div className="bw-scroll"><table className="bw-table an-table">
                  <thead><tr><th className="bw-type">Вік</th><th>Жінки</th><th>Чоловіки</th><th>Частка доходу</th></tr></thead>
                  <tbody>
                    {demoAges.map(a => {
                      const f = demoBy(a, 'female'), m = demoBy(a, 'male')
                      const rev = Number(f?.revenue ?? 0) + Number(m?.revenue ?? 0)
                      return (
                        <tr key={a}>
                          <td className="bw-type">{a}</td>
                          <td title={f ? `${fmtNum(f.users)} користувачів · ${uah(Number(f.revenue))}` : ''}>{fmtNum(f?.purchases ?? 0)}</td>
                          <td title={m ? `${fmtNum(m.users)} користувачів · ${uah(Number(m.revenue))}` : ''}>{fmtNum(m?.purchases ?? 0)}</td>
                          <td>{pct(rev, demoTotal)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table></div>
              ) : <p className="muted">Немає даних про вік і стать за ці місяці.</p>}
              <p className="muted small">У клітинках — покупки; наведіть, щоб побачити користувачів і дохід.</p>
            </div>
          </section>

          {rep.months.length > 0 && (
            <section className="card">
              <div className="card-head"><h3>Покупці за місяцями</h3><span className="muted small">унікальні за місяць · місяці, що потрапляють у період</span></div>
              <div className="bw-scroll"><table className="bw-table an-table">
                <thead><tr><th className="bw-type">Місяць</th><th>Користувачі</th><th>Покупці</th><th>З них уперше</th><th>Покупки</th><th>Дохід</th></tr></thead>
                <tbody>
                  {rep.months.map(m => (
                    <tr key={m.month}>
                      <td className="bw-type">{monthName(m.month)}</td>
                      <td>{fmtNum(m.users)}</td><td>{fmtNum(m.purchasers)}</td><td>{fmtNum(m.first_time)} <span className="muted small">{pct(m.first_time, m.purchasers, 0)}</span></td>
                      <td>{fmtNum(m.purchases)}</td><td>{uah(Number(m.revenue))}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </section>
          )}
            </>
          })}
        </>
      )}
    </div>
  )
}

const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень']
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`

/** Таблиця «назва → сесії, покупки, конверсія, дохід» з часткою від загальних сесій / доходу. */
function RowTable({ rows, total, totalRevenue, compact }: { rows: Row[]; total: number; totalRevenue?: number; compact?: boolean }) {
  if (!rows.length) return <p className="muted">Немає даних за цей період.</p>
  return (
    <div className="bw-scroll">
      <table className={'bw-table an-table' + (compact ? ' compact' : '')}>
        <thead>
          <tr>
            <th className="bw-type">Назва</th><th>Сесії</th>{!compact && <th>Частка</th>}<th>Покупки</th><th>Конверсія</th><th>Дохід</th>
            {totalRevenue != null && <th>Частка доходу</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.name}>
              <td className="bw-type an-name" title={r.name}>{r.name}</td>
              <td>{fmtNum(r.sessions)}</td>
              {!compact && <td>{pct(Number(r.sessions ?? 0), total)}</td>}
              <td>{fmtNum(r.purchases)}</td>
              <td>{pct(Number(r.purchases ?? 0), Number(r.sessions ?? 0), 2)}</td>
              <td>{uah(Number(r.revenue ?? 0))}</td>
              {totalRevenue != null && <td>{pct(Number(r.revenue ?? 0), totalRevenue)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
