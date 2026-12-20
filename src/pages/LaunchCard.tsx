import { useMemo, useState } from 'react'
import type { Launch } from '../types'
import type { ReportsApi } from '../lib/useReports'
import { downloadReport, openReport, uniqueLabel } from '../lib/useReports'
import { adsManagerUrl, daysUntil, eventTimeSource, fmtDate, fmtDateTime, fmtNum, fmtMoney, fmtMoneyCents, launchNo, needsReport, TEATR_SOURCE } from '../lib/format'
import { fillDays, mergeDays, useLaunchCard } from '../lib/launchCard'
import { eventPerTicket, reservedOf, salesByEvent, showsOf, soldOf } from '../lib/tickets'
import { metaSource, metricText, salesSource, sheetsSource, useSyncFreshness, type DataState, type SourceInfo } from '../lib/freshness'
import { ColumnChart } from '../components/Charts'
import { Icon } from '../components/Icon'
import AdsetAds from '../components/AdsetAds'
import { withSymbol } from '../lib/money'
import { sourceLabel } from '../lib/sheets'

const WEEKDAY = new Intl.DateTimeFormat('uk-UA', { weekday: 'short', timeZone: 'UTC' })
const weekday = (iso: string) => WEEKDAY.format(new Date(iso.slice(0, 10) + 'T00:00:00Z'))

function plural(n: number, [one, few, many]: [string, string, string]) {
  const m10 = n % 10, m100 = n % 100
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
}
const days = (n: number) => `${n} ${plural(n, ['день', 'дні', 'днів'])}`

// Дата й час завершення групи за розкладом Meta — у київському часі
const KYIV_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' })
const KYIV_TIME = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' })
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400_000)
/** Статуси, за яких група ще показується (або от-от почне). */
const RUNNING = new Set(['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'WITH_ISSUES'])

const META_STATUS: Record<string, string> = {
  ACTIVE: 'активна', PAUSED: 'на паузі', CAMPAIGN_PAUSED: 'кампанія на паузі', ADSET_PAUSED: 'на паузі',
  ARCHIVED: 'в архіві', DELETED: 'видалена', IN_PROCESS: 'обробляється', WITH_ISSUES: 'з помилками',
}

interface Props {
  launch: Launch | undefined
  /** Усі запуски — щоб порахувати витрати всіх запусків цієї події на проданий квиток */
  allLaunches?: Launch[]
  loading: boolean
  reports: ReportsApi
  canEdit: boolean
  onBack: () => void
  onEdit: (id: number) => void
  /** Після зміни статусу групи в Meta — перечитати запуски (колонка «Статус групи в Meta»). */
  onChanged?: () => void
}

/** Групу можна вимкнути, поки вона крутиться (або чекає на перевірку чи зупинена кампанією). */
const CAN_PAUSE = new Set(['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'WITH_ISSUES', 'CAMPAIGN_PAUSED'])
const CAN_RESUME = new Set(['PAUSED', 'ADSET_PAUSED'])

/** Картка запуску: усі дані події, статистика з Meta по днях. */
export default function LaunchCard({ launch, allLaunches, loading, reports, canEdit, onBack, onEdit, onChanged }: Props) {
  const card = useLaunchCard(launch)
  const [showTable, setShowTable] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const fresh = useSyncFreshness()

  const series = useMemo(() => fillDays(card.daily), [card.daily])
  // Спільна шкала днів для витрат і продажів квитків (знімки щодня о 9:00 та ручні оновлення)
  const rows = useMemo(() => mergeDays(series, card.snapshots), [series, card.snapshots])
  const chart = useMemo(() => rows.map(d => ({
    key: d.day,
    label: fmtDate(d.day, true),
    value: d.spend,
    hint: `${weekday(d.day)}, ${fmtDate(d.day)} · ${fmtNum(d.link_clicks)} ${plural(d.link_clicks, ['клік', 'кліки', 'кліків'])} · ${fmtNum(d.purchases)} ${plural(d.purchases, ['покупка', 'покупки', 'покупок'])}`,
  })), [rows])
  const ticketsSeries = useMemo(() => ({
    label: 'Квитків продано за день',
    values: rows.map(d => (d.ticketsDelta == null ? null : Math.max(0, d.ticketsDelta))),
    notes: rows.map(d => d.tickets == null ? null
      : d.ticketsDelta == null ? `перший знімок, всього ${fmtNum(d.tickets)} шт`
      : [d.deltaDays > 1 ? `за ${days(d.deltaDays)}` : null, d.ticketsDelta < 0 ? `коригування −${fmtNum(-d.ticketsDelta)} шт (проданих стало менше)` : null, `всього ${fmtNum(d.tickets)} шт`].filter(Boolean).join(' · ')),
    format: (n: number) => `${fmtNum(n)} шт`,
    short: (n: number) => fmtNum(n),
  }), [rows])
  const lastSnap = [...rows].reverse().find(d => d.tickets != null)
  const byEvent = useMemo(() => salesByEvent(allLaunches ?? (launch ? [launch] : [])), [allLaunches, launch])

  if (!launch) {
    return (
      <div className="page lcard-page">
        <button className="btn ghost back-btn" onClick={onBack}><Icon name="arrowLeft" />До запусків</button>
        <div className="empty-state card">{loading ? <p>Завантаження…</p> : <><h2>Запуск не знайдено</h2><p>Можливо, його видалили.</p></>}</div>
      </div>
    )
  }

  const l = launch
  const s = card.stats
  // Стан кожного джерела окремо: Meta (статистика групи), продажі Karabas, Google Sheets
  const meta = metaSource(l, s, card.syncing, card.statsErr)
  const sales = salesSource(l, fresh, card.salesSyncing)
  const sheets = sheetsSource(l, fresh)
  // Витрати — найсвіжіше з двох оновлень Meta (статистика групи або щоденне оновлення витрат)
  const spendFromLaunch = !s || meta.newerSpend
  const spend = spendFromLaunch ? l.spent_usd : s.spend
  const spendSub = spend == null ? 'ще не завантажено'
    : !spendFromLaunch ? `Meta на ${fmtDateTime(s!.synced_at)}`
    : l.spent_synced_at ? `Meta на ${fmtDateTime(l.spent_synced_at)}` : 'з Google Sheets'
  const clicks = s?.link_clicks ?? null
  const purchases = s?.purchases ?? null
  const impressions = s?.impressions ?? null
  // Ціна кліку/покупки — за витратами того ж часу, що й кліки (не змішуємо новіші витрати зі старими кліками)
  const metaSpend = s?.spend ?? null
  const mt = (n: number | null, fmt: (n: number) => string = v => fmtNum(v)) => metricText(n, meta.state, fmt)
  const zeroNote = (n: number | null, what: string) => n === 0 && meta.state === 'ok' ? `справжній нуль: Meta не зафіксувала ${what}` : undefined
  const partialNote = meta.state === 'partial' ? 'дані неповні — див. «Джерела даних»' : meta.state === 'missing' ? 'з Meta ще не завантажено' : undefined
  const until = daysUntil(l.event_date)
  const url = adsManagerUrl(l)
  const reps = reports.byLaunch.get(l.id) ?? []
  const detail = l.tickets_detail
  // Суми продажів — у валюті звіту Karabas (колонка «Валюта»), без перерахунку
  const salesCur = detail?.currency || 'UAH'
  const salesSum = (n: number) => withSymbol(fmtNum(Math.round(n)), salesCur)
  // Реклама на проданий квиток: витрати всіх запусків цієї події / продані квитки (без «у реалізації»)
  const tix = eventPerTicket(l, byEvent)
  const updateSales = async () => {
    const res = await card.refreshSales()
    if (!res) return
    setToast(res.launch
      ? `Продажі оновлено: разом у звіті ${fmtNum(res.launch.qty)} шт${res.launch.from != null && res.launch.from !== res.launch.qty ? ` (було ${fmtNum(res.launch.from)})` : ''}`
      : 'Події не знайдено у звіті продажів')
    onChanged?.()
  }
  const firstDay = series[0]?.day ?? l.first_impression_date
  const lastDay = series[series.length - 1]?.day ?? l.last_impression_date

  const st = s?.adset_status ?? null
  const toggle: 'PAUSED' | 'ACTIVE' | null = !canEdit || !l.adset_id || !st ? null : CAN_PAUSE.has(st) ? 'PAUSED' : CAN_RESUME.has(st) ? 'ACTIVE' : null
  const switchAdset = async () => {
    if (!toggle) return
    const name = s?.adset_name ? `«${s.adset_name}»` : l.adset_id
    const ask = toggle === 'PAUSED'
      ? `Вимкнути групу оголошень ${name} у Meta? Реклама перестане показуватися.`
      : `Увімкнути групу оголошень ${name} у Meta? Реклама знову почне показуватися й витрачати бюджет.`
    if (!confirm(ask)) return
    setSwitching(true)
    try {
      const now = await card.setAdsetStatus(toggle)
      setToast(toggle === 'PAUSED' ? `Групу вимкнено · Meta: ${META_STATUS[now ?? ''] ?? now?.toLowerCase() ?? '—'}` : `Групу увімкнено · Meta: ${META_STATUS[now ?? ''] ?? now?.toLowerCase() ?? '—'}`)
      onChanged?.()
      card.refreshAds()
    } catch (e) {
      setToast(`Не вдалося: ${(e as Error).message}`)
    } finally {
      setSwitching(false)
    }
  }

  // План — дата завершення групи в розкладі Meta; факт — останній день з показами саме цієї групи
  const endAt = s?.adset_end ? new Date(s.adset_end) : null
  const planStop = endAt ? KYIV_DAY.format(endAt) : null
  const stillRunning = !!st && RUNNING.has(st) && (!endAt || endAt.getTime() > Date.now())
  const factStop = stillRunning ? null : lastDay
  const planNote = planStop
    ? `о ${KYIV_TIME.format(endAt!)} за розкладом`
    : s ? (l.adset_id ? 'без дати завершення' : 'немає ID групи') : undefined
  const factNote = stillRunning
    ? `ще показується${lastDay ? ` · останній показ ${fmtDate(lastDay)}` : ''}`
    : factStop && planStop
      ? (() => { const d = dayDiff(planStop, factStop); return d > 0 ? `на ${days(d)} раніше плану` : d < 0 ? `на ${days(-d)} пізніше плану` : 'за планом' })()
      : !factStop && s ? 'показів не було' : undefined

  const timeline: { label: string; date: string | null; note?: string; tone?: string }[] = [
    { label: 'Задача на запуск', date: l.task_date },
    { label: 'Старт РК', date: l.start_date },
    { label: 'Перший показ', date: firstDay, tone: 'good' },
    { label: 'Зупинка · план', date: planStop, note: planNote },
    { label: 'Зупинка · факт', date: factStop, note: factNote, tone: factStop ? 'done' : undefined },
    { label: l.event_time ? `Дата події · ${l.event_time}` : 'Дата події', date: l.event_date, tone: 'accent', note: until !== null ? (until > 0 ? `через ${days(until)}` : until === 0 ? 'сьогодні' : `${days(-until)} тому`) : undefined },
  ]

  return (
    <div className="page lcard-page">
      <div className="lc-top">
        <button className="btn ghost back-btn" onClick={onBack}><Icon name="arrowLeft" />До запусків</button>
        <div className="lc-actions">
          {url && <a className="btn" href={url} target="_blank" rel="noreferrer"><Icon name="external" />Ads Manager</a>}
          {l.event_url && <a className="btn" href={l.event_url} target="_blank" rel="noreferrer"><Icon name="external" />Сторінка події</a>}
          {canEdit && <button className="btn primary" onClick={() => onEdit(l.id)}><Icon name="table" />Редагувати</button>}
        </div>
      </div>

      <header className="lc-head">
        <p className="muted small">№{launchNo(l)} · {l.source === TEATR_SOURCE ? 'teatr.org' : `${sourceLabel(l.source, false)} · ${l.year}`}{l.campaign_type ? ` · ${l.campaign_type}` : ''}</p>
        <h1>{l.event_name ?? 'Без назви'}</h1>
        <div className="lc-sub">
          <span><Icon name="calendar" size={15} />{l.event_date ? `${weekday(l.event_date)}, ${fmtDate(l.event_date)}` : '—'}{l.event_time && <b className="etime-strong" title={`Час події ${eventTimeSource(l.event_time_source)}`}>{l.event_time}</b>}</span>
          {(l.city || l.venue) && <span className="lc-place">{[l.city, l.venue].filter(Boolean).join(' · ')}
            {l.hall_capacity ? <em className="lc-cap" title={l.venue_id ? 'Ємність залу з довідника місць проведення' : 'Ємність залу'}>{l.hall_capacity.toLocaleString('uk-UA')} місць{showsOf(l) > 1 ? ` × ${showsOf(l)} покази` : ''}</em> : null}</span>}
          <span className={'pill ' + (l.status === 'в показе' ? 'pill-on' : 'pill-off')}>{l.status}</span>
          {st && <span className="muted small">Meta: {META_STATUS[st] ?? st.toLowerCase()}</span>}
          {factStop && <span className="lc-stopped small" title="Останній день з показами цієї групи оголошень"><Icon name="pause" size={12} />зупинено {fmtDate(factStop)}</span>}
          {toggle && (
            <button type="button" className={'btn small lc-adset-btn' + (toggle === 'PAUSED' ? ' danger' : '')} onClick={switchAdset} disabled={switching || card.syncing}
              title={toggle === 'PAUSED' ? 'Зупинити покази цієї групи оголошень у Meta' : 'Відновити покази цієї групи оголошень у Meta'}>
              <Icon name={switching ? 'refresh' : toggle === 'PAUSED' ? 'pause' : 'play'} size={14} className={switching ? 'spin' : undefined} />
              {switching ? (toggle === 'PAUSED' ? 'Вимикаю…' : 'Вмикаю…') : toggle === 'PAUSED' ? 'Вимкнути адсет' : 'Увімкнути адсет'}
            </button>
          )}
        </div>
      </header>

      <section className="card lc-timeline" aria-label="Ключові дати">
        {timeline.map(t => (
          <div key={t.label} className={'lc-tl' + (t.tone ? ' ' + t.tone : '') + (t.date ? '' : ' empty')}>
            <span className="lc-dot" />
            <span className="lc-tl-label">{t.label}</span>
            <b>{t.date ? fmtDate(t.date) : '—'}</b>
            {t.note && <span className="muted small">{t.note}</span>}
          </div>
        ))}
      </section>

      <section className="lc-sources card" aria-label="Джерела даних">
        <span className="lc-sources-title">Джерела даних</span>
        <Source name="Meta" info={meta} />
        <Source name="Продажі Karabas" info={sales} />
        <Source name="Google Sheets" info={sheets} />
      </section>

      <section className="lc-kpis">
        <Kpi label="Витрачено" value={spend == null ? 'не завантажено' : fmtMoneyCents(spend)} muted={spend == null}
          sub={[l.total_budget ? `з бюджету ${fmtMoney(l.total_budget)}` : l.daily_budget ? `${fmtMoney(l.daily_budget)} / день` : null, spendSub].filter(Boolean).join(' · ')} />
        <Kpi label="Кліки по посиланню" {...mt(clicks)}
          sub={clicks && metaSpend ? `${fmtMoneyCents(metaSpend / clicks)} за клік` : zeroNote(clicks, 'кліків') ?? partialNote} />
        <Kpi label="Конверсії (покупки)" {...mt(purchases)}
          sub={purchases && metaSpend ? `${fmtMoneyCents(metaSpend / purchases)} за покупку` : zeroNote(purchases, 'покупок із реклами') ?? partialNote ?? 'покупки на сайті з Meta'} accent={!!purchases} />
        <Kpi
          label="Квитків продано"
          value={l.tickets_sold != null ? fmtNum(soldOf(l)) : sales.state === 'loading' ? '…' : sales.state === 'none' ? 'немає у звіті' : 'не завантажено'}
          muted={l.tickets_sold == null}
          sub={l.tickets_sold == null ? (sales.state === 'none' ? 'це не нуль: подію не знайдено у звітах продажів' : 'звіт продажів ще не завантажено')
            : [soldOf(l) === 0 ? 'справжній нуль за звітом' : null, sales.state === 'partial' ? 'останній звіт цю подію не містив' : null,
               reservedOf(l) ? `ще ${fmtNum(reservedOf(l))} у реалізації` : null,
               tix.perTicket ? `≈ ${fmtMoneyCents(tix.perTicket)} реклами на квиток` : null,
               lastSnap?.ticketsDelta != null ? `${lastSnap.ticketsDelta >= 0 ? '+' : '−'}${fmtNum(Math.abs(lastSnap.ticketsDelta))} за ${lastSnap.deltaDays > 1 ? days(lastSnap.deltaDays) : 'добу'}` : null,
               l.tickets_detail?.sum ? salesSum(l.tickets_detail.sum) : null,
               l.tickets_detail?.by === 'moved' ? `у звіті дата ${fmtDate(l.tickets_detail.report_date, true)}` : null,
               ].filter(Boolean).join(' · ')}
          title={[
            ...(l.tickets_detail?.sessions ?? []).map(x => `${x.session}: продано ${fmtNum(x.sold)}, у реалізації ${fmtNum(x.reserved)}, разом ${fmtNum(x.qty)}`),
            'Рахуються лише фактично продані квитки; «у реалізації» ще не продані.',
            'Реклама на квиток — витрати на рекламу / усі продані квитки події (з будь-якого каналу); це не ціна покупки, атрибутованої Meta (вона — у «Конверсії»).',
            tix.perTicket && tix.event ? `Реклама на квиток: витрати ${tix.event.launches > 1 ? `усіх ${tix.event.launches} запусків події` : 'запуску'} ${fmtMoneyCents(tix.event.spent)} / ${fmtNum(tix.event.sold)} продано` : null,
          ].filter(Boolean).join('\n')}
        />
        <Kpi label="Покази" {...mt(impressions)} sub={s?.reach ? `охоплення ${fmtNum(s.reach)}` : zeroNote(impressions, 'показів') ?? partialNote} />
        <Kpi label="CTR по посиланню"
          {...(clicks != null && impressions ? { value: `${fmtNum((clicks / impressions) * 100, 2)}%`, muted: false } : impressions === 0 ? { value: '—', muted: true } : mt(null))}
          sub={impressions && s?.spend ? `CPM ${fmtMoneyCents((s.spend / impressions) * 1000)}` : impressions === 0 ? 'показів не було' : partialNote} />
      </section>

      <section className="card lc-section">
        <div className="lc-sec-head">
          <div>
            <h2>Витрати й продажі квитків по днях</h2>
            <p className="muted small">
              {card.syncing ? 'Оновлюю з Meta…' : s ? `Дані Meta на ${fmtDateTime(s.synced_at)}` : l.adset_id ? 'Ще не завантажено' : 'У запуску немає ID групи оголошень'}
              {s?.adset_name && <> · група «{s.adset_name}»</>}
              {l.adset_id && <> · під час показів оновлюється щодня о 9:00</>}
            </p>
          </div>
          {l.adset_id && (
            <button className="btn" onClick={card.refreshStats} disabled={card.syncing} aria-label="Оновити з Meta">
              <Icon name="refresh" className={card.syncing ? 'spin' : undefined} /><span className="hide-sm">Оновити з Meta</span>
            </button>
          )}
        </div>
        {(card.statsErr || s?.error) && <div className="notice err">{card.statsErr ?? s?.error}</div>}
        <ColumnChart
          data={chart}
          height={240}
          format={n => fmtMoney(n)}
          ariaLabel="Витрати Meta і продані квитки по днях"
          emptyText={card.syncing || !card.loaded ? 'Завантаження…' : 'Показів ще не було'}
          secondary={ticketsSeries}
          labels="all"
          labelFormat={n => (n >= 100 ? fmtMoney(Math.round(n)) : fmtMoneyCents(n))}
        />
        {card.snapshots.length > 0 && card.snapshots.length < 2 && (
          <p className="muted small lc-note">Продажі по днях рахуються як різниця між щоденними знімками звіту (щодня о 9:00). Перший знімок — {fmtDate(card.snapshots[0].day)}, приріст з’явиться з наступного.</p>
        )}
        {rows.length > 0 && (
          <>
            <button className="link-btn lc-toggle" onClick={() => setShowTable(v => !v)} aria-expanded={showTable}>
              {showTable ? 'Сховати таблицю' : `Таблиця по днях (${rows.length})`} <span aria-hidden>{showTable ? '▴' : '▾'}</span>
            </button>
            {showTable && (
              <div className="table-wrap lc-days">
                <table className="table">
                  <thead>
                    <tr>
                      <th>День</th><th className="num">Витрати</th><th className="num">Покази</th><th className="num">Охоплення</th><th className="num">Кліки</th><th className="num">Покупки</th>
                      <th className="num" title="Скільки квитків продано за день: різниця між знімками звіту продажів (лише продані, без «у реалізації»)">Квитків за день</th>
                      <th className="num" title="Продано квитків на цей день за звітом продажів (без «у реалізації»)">Продано всього</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(d => (
                      <tr key={d.day} className={d.spend || d.tickets != null ? '' : 'muted'}>
                        <td className="nowrap">{weekday(d.day)}, {fmtDate(d.day)}</td>
                        <td className="num">{fmtMoneyCents(d.spend)}</td>
                        <td className="num">{fmtNum(d.impressions)}</td>
                        <td className="num">{fmtNum(d.reach)}</td>
                        <td className="num">{fmtNum(d.link_clicks)}</td>
                        <td className="num">{fmtNum(d.purchases)}</td>
                        <td className="num" title={[d.deltaDays > 1 ? `Приріст за ${days(d.deltaDays)} (між знімками був пропуск)` : null, d.ticketsDelta != null && d.ticketsDelta < 0 ? 'Коригування: проданих квитків у звіті стало менше (повернення окремо не підтверджене)' : null].filter(Boolean).join('\n') || undefined}>
                          {d.ticketsDelta == null ? <span className="muted">—</span> : <b className="t-delta">{d.ticketsDelta > 0 ? '+' : ''}{fmtNum(d.ticketsDelta)}{d.deltaDays > 1 ? '*' : ''}</b>}
                        </td>
                        <td className="num">{d.tickets == null ? <span className="muted">—</span> : fmtNum(d.tickets)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th>Разом</th>
                      <th className="num">{fmtMoneyCents(rows.reduce((a, d) => a + d.spend, 0))}</th>
                      <th className="num">{fmtNum(rows.reduce((a, d) => a + d.impressions, 0))}</th>
                      <th className="num">{fmtNum(s?.reach)}</th>
                      <th className="num">{fmtNum(rows.reduce((a, d) => a + d.link_clicks, 0))}</th>
                      <th className="num">{fmtNum(rows.reduce((a, d) => a + d.purchases, 0))}</th>
                      <th className="num">{rows.some(d => d.ticketsDelta != null) ? `+${fmtNum(rows.reduce((a, d) => a + (d.ticketsDelta ?? 0), 0))}` : '—'}</th>
                      <th className="num">{lastSnap ? fmtNum(lastSnap.tickets) : '—'}</th>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card lc-section lc-sales" aria-label="Рядок зі звіту продажів">
        <div className="lc-sec-head">
          <div>
            <h2>Продаж квитків · рядок зі звіту</h2>
            <p className="muted small">
              {card.salesSyncing ? 'Оновлюю зі звіту продажів Karabas…' : l.tickets_synced_at ? `Звіт продажів Karabas на ${fmtDateTime(l.tickets_synced_at)}` : 'Ще не оновлювалось'}
              {' · '}для майбутніх подій оновлюється щодня о 9:00
            </p>
          </div>
          {canEdit && (
            <button className="btn" onClick={updateSales} disabled={card.salesSyncing} title="Підтягнути свіжі продажі цієї події зі звіту продажів Karabas">
              <Icon name="ticket" className={card.salesSyncing ? 'pulse' : undefined} />{card.salesSyncing ? 'Оновлюю…' : 'Оновити продажі'}
            </button>
          )}
        </div>
        {card.salesErr && <div className="notice err">{card.salesErr}</div>}
        {detail?.by === 'moved' && (
          <div className="notice warn">У звіті продажів подія стоїть на {fmtDate(detail.report_date)}, а в таблиці — на {fmtDate(l.event_date)}. Схоже, подію перенесли.</div>
        )}
        {detail && detail.sessions.length ? (
          <div className="lc-sales-wrap">
            <table className="table lc-sales-table">
              <thead>
                <tr>
                  <th>Подія</th><th>Захід</th><th>Організатор</th>
                  <th className="num">Продано, шт</th><th className="num">У реалізації, шт</th><th className="num">Разом, шт</th><th className="num">Сума, {withSymbol('', salesCur).trim()}</th>
                </tr>
              </thead>
              <tbody>
                {detail.sessions.map((x, i) => (
                  <tr key={i}>
                    <td>{x.title}</td>
                    <td>{x.session}{x.report ? <span className="muted small"> · звіт №{x.report}</span> : null}</td>
                    <td>{x.organizer || <span className="muted">—</span>}</td>
                    <td className="num">{fmtNum(x.sold)}</td>
                    <td className="num">{fmtNum(x.reserved)}</td>
                    <td className="num"><b>{fmtNum(x.qty)}</b></td>
                    <td className="num">{fmtNum(Math.round(x.sum))}</td>
                  </tr>
                ))}
              </tbody>
              {detail.sessions.length > 1 && (
                <tfoot>
                  <tr>
                    <th colSpan={3}>Разом по події</th>
                    <th className="num">{fmtNum(detail.sold)}</th>
                    <th className="num">{fmtNum(detail.reserved)}</th>
                    <th className="num">{fmtNum(l.tickets_sold)}</th>
                    <th className="num">{fmtNum(Math.round(detail.sum))}</th>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        ) : null}
        {detail && detail.sessions.length ? (
          <ul className="lc-sales-cards">
            {detail.sessions.map((x, i) => (
              <li key={i}>
                <b>{x.session}</b>
                <span className="muted small">{[x.organizer, x.report ? `звіт №${x.report}` : null].filter(Boolean).join(' · ')}</span>
                <dl>
                  <dt>Продано</dt><dd>{fmtNum(x.sold)}</dd>
                  <dt>У реалізації</dt><dd>{fmtNum(x.reserved)}</dd>
                  <dt>Разом, шт</dt><dd><b>{fmtNum(x.qty)}</b></dd>
                  <dt>Сума</dt><dd>{salesSum(x.sum)}</dd>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            Події немає у звітах продажів Karabas: її рядок шукається за назвою, датою та містом.
            {canEdit ? ' Якщо продаж уже відкрито, натисніть «Оновити продажі».' : ''}
          </p>
        )}
        <p className="muted small lc-note">«Квитків продано» — лише фактично продані квитки рекламованого сеансу (час події в шапці). Інші сеанси того ж дня не додаються; «у реалізації» показано окремо.</p>
      </section>

      <AdsetAds data={card.ads} syncing={card.adsSyncing} error={card.adsErr} hasAdset={!!l.adset_id} onRefresh={card.refreshAds}
        onSetAdStatus={canEdit ? async (adId, status) => { const now = await card.setAdStatus(adId, status); onChanged?.(); return now } : undefined}
        adsetStatus={st} adsetToggle={toggle ? { action: toggle, busy: switching, disabled: card.syncing, onClick: switchAdset } : null} />

      <div className="lc-grid">
        <Collapsible title="Дані запуску" summary={[
          l.campaign_type, l.status,
          l.total_budget != null ? `бюджет ${fmtMoney(l.total_budget)}` : l.daily_budget != null ? `${fmtMoney(l.daily_budget)} на день` : null,
          l.meta_status ? `Meta: ${l.meta_status.replace(/\s*\(.*\)$/, '').toLowerCase()}` : null,
        ].filter(Boolean).join(' · ')}>
          <dl className="lc-dl">
            <Field k="Дата події" v={l.event_date ? `${weekday(l.event_date)}, ${fmtDate(l.event_date)}` : null} />
            <Field k="Час події" v={l.event_time ? `${l.event_time} · ${eventTimeSource(l.event_time_source)}` : null} />
            <Field k="Тип РК" v={l.campaign_type} />
            <Field k="Статус" v={l.status} />
            <Field k="Добовий бюджет" v={l.daily_budget != null ? fmtMoney(l.daily_budget) : null} />
            <Field k="Загальний бюджет" v={l.total_budget != null ? fmtMoney(l.total_budget) : null} />
            <Field k="Уточнення бюджету" v={l.budget_note} />
            <Field k="Витрачено (таблиця)" v={l.spent_usd != null ? fmtMoneyCents(l.spent_usd) : null} />
            <Field k="ID групи" v={l.adset_id} mono />
            <Field k="Група в Meta" v={s?.adset_name} />
            <Field k="Старт групи в Meta" v={s?.adset_start ? fmtDateTime(s.adset_start) : null} />
            <Field k="Завершення групи" v={s?.adset_end ? fmtDateTime(s.adset_end) : null} />
            <Field k="Статус групи в Meta" v={l.meta_status} />
            <Field k="Запуск" v={l.is_launched ? 'так' : 'ні'} />
            {needsReport(l) && <Field k="Звіт" v={l.is_reported ? 'так' : 'ні'} />}
            <Field k="Примітка" v={l.note} />
            <Field k="Примітка (Meta)" v={l.meta_comment} />
            <Field k="Посилання в оголошенні" v={l.meta_ad_link} link />
            <Field k="Посилання на крео" v={l.creative_link} link />
            <Field k="Сторінка події" v={l.event_url} link />
            <Field k="Оновлено" v={fmtDateTime(l.updated_at)} />
          </dl>
        </Collapsible>

        <div className="lc-col">
          {(l.brief || l.headline || l.ad_text) && (
            <Collapsible title="Тексти" summary={[l.brief && 'завдання на запуск', l.headline && 'заголовок', l.ad_text && 'текст оголошення'].filter(Boolean).join(', ')}>
              {l.brief && <><h3>Завдання на запуск</h3><p className="lc-text">{l.brief}</p></>}
              {l.headline && <><h3>Заголовок</h3><p className="lc-text">{l.headline}</p></>}
              {l.ad_text && <><h3>Текст оголошення</h3><p className="lc-text">{l.ad_text}</p></>}
            </Collapsible>
          )}
          <section className="card lc-section">
            <h2>Звіти</h2>
            {reps.length ? (
              <ul className="lc-reps">
                {reps.map((r, i) => (
                  <li key={r.id}>
                    <span>{uniqueLabel(reps, i)}</span>
                    <span className="lc-rep-actions">
                      <button className="btn ghost small" onClick={() => openReport(r).catch(e => setToast((e as Error).message))}><Icon name="eye" size={15} />Переглянути</button>
                      <button className="btn ghost small" onClick={() => downloadReport(r).catch(e => setToast((e as Error).message))}><Icon name="download" size={15} />Скачати</button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">{needsReport(l) ? 'Звіту ще немає.' : 'Для таблиці teatr.org звіт не потрібен.'}</p>}
          </section>
        </div>
      </div>
      {toast && <div className="toast" role="status" onAnimationEnd={() => setToast(null)}>{toast}</div>}
    </div>
  )
}

function Kpi({ label, value, sub, accent, title, muted }: { label: string; value: string; sub?: string; accent?: boolean; title?: string; muted?: boolean }) {
  return (
    <div className={'card kpi' + (accent ? ' accent' : '')} title={title || undefined}>
      <span className="kpi-label">{label}</span>
      <span className={'kpi-value' + (muted ? ' kpi-nodata' : '')}>{value}</span>
      {sub && <span className="kpi-sub">{sub}</span>}
    </div>
  )
}

const STATE_LABEL: Record<DataState, string> = { ok: 'актуально', partial: 'неповні', missing: 'немає даних', none: 'немає', loading: 'оновлюю' }
const STATE_ICON: Record<DataState, 'check' | 'alert' | 'refresh' | 'close'> = { ok: 'check', partial: 'alert', missing: 'close', none: 'close', loading: 'refresh' }
/** Одне джерело даних: назва, стан (іконка + слово, не лише колір) і свіжість. */
function Source({ name, info }: { name: string; info: SourceInfo }) {
  return (
    <span className={`lc-src lc-src-${info.state}`} title={info.detail}>
      <Icon name={STATE_ICON[info.state]} size={14} className={info.state === 'loading' ? 'spin' : undefined} />
      <b>{name}</b>
      <span className="lc-src-state">{STATE_LABEL[info.state]}</span>
      <span className="lc-src-text">{info.text}</span>
      {info.detail && info.state !== 'ok' && <span className="lc-src-detail">{info.detail}</span>}
    </span>
  )
}

/** Розділ унизу картки: спершу згорнутий — заголовок, короткий підсумок і кнопка «Подробиці». */
function Collapsible({ title, summary, children }: { title: string; summary?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = `lc-${title.replace(/\s+/g, '-')}`
  return (
    <section className={'card lc-section lc-collapsible' + (open ? ' open' : '')}>
      <div className="lc-coll-head">
        <div className="lc-coll-title">
          <h2>{title}</h2>
          {!open && summary && <p className="muted small">{summary}</p>}
        </div>
        <button type="button" className="btn small lc-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen(v => !v)}>
          {open ? 'Згорнути' : 'Подробиці'}<Icon name="arrowRight" size={13} className="lc-chev" />
        </button>
      </div>
      {open && <div id={id} className="lc-coll-body">{children}</div>}
    </section>
  )
}

function Field({ k, v, link, mono }: { k: string; v: string | null | undefined; link?: boolean; mono?: boolean }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className={mono ? 'mono' : undefined}>
        {!v ? <span className="muted">—</span> : link && /^https?:\/\//.test(v) ? <a href={v} target="_blank" rel="noreferrer">{v}</a> : v}
      </dd>
    </>
  )
}
