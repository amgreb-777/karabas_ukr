import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import type { Member } from '../types'
import { roleLabel } from '../App'
import { Icon } from '../components/Icon'
import { fmtMoneyCents } from '../lib/format'
import { baseCurrency } from '../lib/money'
import {
  ACTIONS, GROUPS, actionsOf, ago, describe, FIELD_LABELS, fmtValue, launchLabel, snapLabel,
  type ActionGroup, type ActivityRow, type ActivitySummary, type SpendChange,
} from '../lib/activity'

type Period = 'today' | 'week' | 'month' | 'all'
const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: 'Сьогодні' },
  { id: 'week', label: '7 днів' },
  { id: 'month', label: '30 днів' },
  { id: 'all', label: 'Усе' },
]
const PAGE = 100

function since(p: Period): string | null {
  if (p === 'all') return null
  const d = new Date()
  if (p === 'today') d.setHours(0, 0, 0, 0)
  else d.setDate(d.getDate() - (p === 'week' ? 7 : 30))
  return d.toISOString()
}

const dayFmt = new Intl.DateTimeFormat('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' })
const dayKey = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}
function dayLabel(iso: string) {
  const k = dayKey(iso)
  const now = new Date()
  if (k === dayKey(now.toISOString())) return 'Сьогодні'
  now.setDate(now.getDate() - 1)
  if (k === dayKey(now.toISOString())) return 'Вчора'
  const s = dayFmt.format(new Date(iso))
  return s[0].toUpperCase() + s.slice(1)
}
const time = (iso: string) => new Date(iso).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })

interface Props {
  myId: string
  user: string
  onUserChange: (id: string) => void
  onOpenLaunch: (id: number) => void
}

/** Журнал дій учасників (лише для власника). */
export default function Activity({ myId, user, onUserChange, onOpenLaunch }: Props) {
  const [period, setPeriod] = useState<Period>('week')
  const [group, setGroup] = useState<'' | ActionGroup>('')
  const [members, setMembers] = useState<Member[]>([])
  const [summary, setSummary] = useState<ActivitySummary[]>([])
  const [rows, setRows] = useState<ActivityRow[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [tick, setTick] = useState(0)

  useEffect(() => {
    supabase.from('workspace_members').select('user_id,email,full_name,role,created_at').order('created_at')
      .then(({ data }) => setMembers((data as Member[]) ?? []))
  }, [tick])

  useEffect(() => {
    supabase.rpc('activity_summary', { p_since: since(period) }).then(({ data, error }) => {
      if (error) setErr(error.message)
      setSummary((data as ActivitySummary[]) ?? [])
    })
  }, [period, tick])

  const fetchPage = useCallback(async (offset: number) => {
    let q = supabase.from('activity_log').select('id,at,user_id,actor_email,action,launch_id,details').order('at', { ascending: false }).order('id', { ascending: false })
    const s = since(period)
    if (s) q = q.gte('at', s)
    if (user) q = q.eq('user_id', user)
    if (group) q = q.in('action', actionsOf(group))
    const { data, error } = await q.range(offset, offset + PAGE - 1)
    if (error) throw error
    return (data as ActivityRow[]) ?? []
  }, [period, user, group])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setErr(null)
    fetchPage(0)
      .then(d => { if (alive) { setRows(d); setMore(d.length === PAGE); setOpen(new Set()) } })
      .catch(e => alive && setErr(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [fetchPage, tick])

  async function loadMore() {
    setLoading(true)
    try {
      const d = await fetchPage(rows.length)
      setRows(r => [...r, ...d])
      setMore(d.length === PAGE)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  // Учасники + ті, кого вже видалили, але їхні дії лишились у журналі
  const people = useMemo(() => {
    const byId = new Map(summary.map(s => [s.user_id ?? '', s]))
    const list = members.map(m => ({ id: m.user_id, name: m.full_name || m.email, email: m.email, role: m.role as Member['role'] | null, s: byId.get(m.user_id) }))
    for (const s of summary) {
      if (s.user_id && !members.some(m => m.user_id === s.user_id))
        list.push({ id: s.user_id, name: s.actor_email ?? 'Видалений учасник', email: s.actor_email ?? '', role: null, s })
    }
    return list.sort((a, b) => (b.s?.last_at ?? '').localeCompare(a.s?.last_at ?? ''))
  }, [members, summary])
  const nameOf = (r: ActivityRow) => {
    const p = people.find(x => x.id === r.user_id)
    return p ? p.name : r.actor_email ?? 'Система'
  }

  const toggle = (id: number) => setOpen(s => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })

  return (
    <div className="page activity">
      <div className="page-head">
        <div>
          <h1>Журнал дій</h1>
          <p className="muted">Хто й що робив у робочому просторі. Журнал бачить лише власник, записи не можна змінити чи видалити.</p>
        </div>
        <button className="btn" onClick={() => setTick(t => t + 1)} disabled={loading} aria-label="Оновити">
          <Icon name="refresh" className={loading ? 'spin' : undefined} /><span className="hide-sm">Оновити</span>
        </button>
      </div>

      <div className="toolbar">
        <div className="seg" role="group" aria-label="Період">
          {PERIODS.map(p => (
            <button key={p.id} className={period === p.id ? 'on' : ''} onClick={() => setPeriod(p.id)}>{p.label}</button>
          ))}
        </div>
        <select className="act-select" value={user} onChange={e => onUserChange(e.target.value)} aria-label="Учасник">
          <option value="">Усі учасники</option>
          {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.id === myId ? ' (ви)' : ''}</option>)}
        </select>
        <select className="act-select" value={group} onChange={e => setGroup(e.target.value as typeof group)} aria-label="Тип дій">
          <option value="">Усі дії</option>
          {GROUPS.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
        </select>
        {(user || group) && <button className="btn ghost small" onClick={() => { onUserChange(''); setGroup('') }}>Скинути</button>}
      </div>

      <div className="card act-people">
        <h3>Активність учасників · {PERIODS.find(p => p.id === period)!.label.toLowerCase()}</h3>
        <ul>
          {people.map(p => (
            <li key={p.id}>
              <button className={'act-person' + (user === p.id ? ' on' : '')} onClick={() => onUserChange(user === p.id ? '' : p.id)} aria-pressed={user === p.id}>
                <span className="avatar">{p.name[0]?.toUpperCase()}</span>
                <span className="act-person-main">
                  <b>{p.name}{p.id === myId && <span className="muted small"> (ви)</span>}</b>
                  <span className="muted small">
                    {p.role ? roleLabel(p.role) : 'видалений'} · {p.s ? `остання дія ${ago(p.s.last_at)}` : 'дій немає'}
                  </span>
                </span>
                <span className="act-stats">
                  <Stat n={p.s?.logins} forms={['вхід', 'входи', 'входів']} />
                  <Stat n={p.s?.launch_changes} forms={['зміна запуску', 'зміни запусків', 'змін запусків']} />
                  <Stat n={(p.s?.report_uploads ?? 0) + (p.s?.report_reads ?? 0)} forms={['дія зі звітами', 'дії зі звітами', 'дій зі звітами']} />
                  <Stat n={p.s?.exports} forms={['експорт', 'експорти', 'експортів']} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {err && <div className="notice err">{err}</div>}

      <div className="card act-feed">
        {rows.length === 0 && !loading && <p className="empty-table">За цей період дій немає.</p>}
        {rows.map((r, i) => {
          const meta = ACTIONS[r.action] ?? { label: r.action, icon: 'table' as const }
          const head = i === 0 || dayKey(rows[i - 1].at) !== dayKey(r.at)
          const target = launchLabel(r.details)
          const text = describe(r)
          const changes = r.action === 'launch.update' && !Array.isArray(r.details.changes) ? Object.entries(r.details.changes ?? {}) : []
          const spend = r.action === 'spend.refresh' && Array.isArray(r.details.changes) ? r.details.changes as SpendChange[] : []
          const failedItems = r.action === 'spend.refresh' ? r.details.failed_items ?? [] : []
          const expandable = changes.length > 0 || spend.length > 0 || failedItems.length > 0
          const isOpen = open.has(r.id)
          return (
            <Fragment key={r.id}>
              {head && <h4 className="act-day">{dayLabel(r.at)}</h4>}
              <div className={'act-item g-' + (ACTIONS[r.action]?.group ?? 'other')}>
                <span className="act-time">{time(r.at)}</span>
                <span className="act-ico"><Icon name={meta.icon} size={15} /></span>
                <div className="act-body">
                  <div className="act-line"><b>{nameOf(r)}</b><span>{meta.label}</span></div>
                  {target && (
                    r.action !== 'launch.delete' && r.launch_id
                      ? <button className="link-btn act-target" onClick={() => onOpenLaunch(r.launch_id!)}>{target}</button>
                      : <span className="act-target">{target}</span>
                  )}
                  {text && (expandable ? (
                    <button className="link-btn act-text" onClick={() => toggle(r.id)} aria-expanded={isOpen}>
                      {text} <span aria-hidden>{isOpen ? '▴' : '▾'}</span>
                    </button>
                  ) : <span className="act-text muted">{text}</span>)}
                  {isOpen && (spend.length > 0 || failedItems.length > 0) && (
                    <dl className="act-changes">
                      {spend.map(c => (
                        <Fragment key={c.id}>
                          <dt>
                            {c.id ? <button className="link-btn" onClick={() => onOpenLaunch(c.id)}>{snapLabel(c)}</button> : snapLabel(c)}
                          </dt>
                          <dd><s>{c.from === null ? '—' : fmtMoneyCents(c.from, c.currency ?? baseCurrency())}</s> → <span>{fmtMoneyCents(c.to, c.currency ?? baseCurrency())}</span></dd>
                        </Fragment>
                      ))}
                      {failedItems.map(f => (
                        <Fragment key={f.id}>
                          <dt>Не знайдено: ID {f.id}</dt>
                          <dd>{f.launches.map(l => snapLabel(l)).join('; ') || '—'} <span className="muted">· {f.error}</span></dd>
                        </Fragment>
                      ))}
                    </dl>
                  )}
                  {isOpen && changes.length > 0 && (
                    <dl className="act-changes">
                      {changes.map(([k, c]) => (
                        <Fragment key={k}>
                          <dt>{FIELD_LABELS[k] ?? k}</dt>
                          <dd><s>{fmtValue(k, c.from)}</s> → <span>{fmtValue(k, c.to)}</span></dd>
                        </Fragment>
                      ))}
                    </dl>
                  )}
                </div>
              </div>
            </Fragment>
          )
        })}
        {more && (
          <div className="act-more">
            <button className="btn" onClick={loadMore} disabled={loading}>{loading ? 'Завантаження…' : 'Показати ще'}</button>
          </div>
        )}
      </div>
    </div>
  )
}

function plural(n: number, [one, few, many]: [string, string, string]) {
  const m10 = n % 10, m100 = n % 100
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
}

function Stat({ n, forms }: { n: number | undefined; forms: [string, string, string] }) {
  const label = plural(n ?? 0, forms)
  return (
    <span className={'act-stat' + (n ? '' : ' zero')} title={`${n ?? 0} ${label}`}>
      <b>{n ?? 0}</b><span>{label}</span>
    </span>
  )
}
