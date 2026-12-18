import { useEffect, useState } from 'react'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import type { Member, Role } from '../types'
import { roleLabel } from '../App'
import { Icon } from '../components/Icon'
import { ago, type ActivitySummary } from '../lib/activity'
import { accessSummary, parseLaunchList, useMyAccess } from '../lib/myAccess'

interface Credentials {
  email: string
  password: string
  name?: string | null
  isReset?: boolean
}

async function callAdmin(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('admin-users', { body })
  if (error) {
    let msg = error.message
    if (error instanceof FunctionsHttpError) {
      try {
        msg = (await error.context.json()).error ?? msg
      } catch { /* ignore */ }
    }
    throw new Error(msg)
  }
  return data
}

export function inviteText(c: Credentials) {
  const url = window.location.origin
  return [
    c.isReset ? 'Новий тимчасовий пароль до робочого простору «Карабас · Запуски РК»' : `${c.name ? c.name + ', з' : 'З'}апрошую до робочого простору «Карабас · Запуски РК»`,
    '',
    `Посилання: ${url}`,
    `Логін: ${c.email}`,
    `Тимчасовий пароль: ${c.password}`,
    '',
    'Після входу система попросить придумати власний пароль.',
  ].join('\n')
}

export default function Team({ role, myId, onChangePassword, onOpenActivity }: { role: Role; myId: string; onChangePassword: () => void; onOpenActivity: (userId: string) => void }) {
  const [members, setMembers] = useState<Member[]>([])
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [newRole, setNewRole] = useState<Role>('editor')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [creds, setCreds] = useState<Credentials | null>(null)
  const isOwner = role === 'owner'
  const [lastSeen, setLastSeen] = useState<Map<string, string>>(new Map())
  const [accessFor, setAccessFor] = useState<string | null>(null)
  const [years, setYears] = useState<number[]>([])
  const mine = useMyAccess()

  async function load() {
    const { data } = await supabase.from('workspace_members').select('*').order('created_at')
    setMembers((data as Member[]) ?? [])
  }
  useEffect(() => {
    load()
  }, [])
  // Остання активність учасників — лише для власника (журнал читає тільки він)
  useEffect(() => {
    if (!isOwner) return
    supabase.rpc('activity_summary', { p_since: null }).then(({ data }) => {
      const m = new Map<string, string>()
      for (const r of (data as ActivitySummary[] | null) ?? []) if (r.user_id) m.set(r.user_id, r.last_at)
      setLastSeen(m)
    })
  }, [isOwner])
  // Роки для обмеження доступу: від найранішого запуску, який бачить власник, до наступного року
  useEffect(() => {
    if (!isOwner) return
    supabase.from('launches').select('year').order('year').limit(1).then(({ data }) => {
      const now = new Date().getFullYear()
      const from = Math.min((data?.[0] as { year?: number } | undefined)?.year ?? now, now)
      setYears(Array.from({ length: now + 2 - from }, (_, i) => from + i))
    })
  }, [isOwner])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    setBusy(true)
    try {
      const res = await callAdmin({ action: 'create', email, role: newRole, full_name: name })
      setCreds({ email: res.email, password: res.password, name: name.trim() || null })
      setEmail('')
      setName('')
      load()
    } catch (e2) {
      setErr((e2 as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function reset(m: Member) {
    if (!confirm(`Видати новий тимчасовий пароль для ${m.email}? Старий пароль перестане діяти.`)) return
    setErr(null)
    try {
      const res = await callAdmin({ action: 'reset', user_id: m.user_id })
      setCreds({ email: res.email, password: res.password, name: m.full_name, isReset: true })
    } catch (e2) {
      setErr((e2 as Error).message)
    }
  }
  async function changeRole(m: Member, r: Role) {
    const { error } = await supabase.from('workspace_members').update({ role: r }).eq('user_id', m.user_id)
    if (error) setErr(error.message)
    load()
  }
  async function removeMember(m: Member) {
    if (!confirm(`Видалити ${m.email}? Людина втратить доступ, акаунт буде видалено.`)) return
    setErr(null)
    try {
      await callAdmin({ action: 'delete', user_id: m.user_id })
      load()
    } catch (e2) {
      setErr((e2 as Error).message)
    }
  }

  return (
    <div className="page team">
      <div className="page-head">
        <div>
          <h1>Команда</h1>
          <p className="muted">Хто має доступ до робочого простору запусків.</p>
        </div>
        <button className="btn" onClick={onChangePassword}><Icon name="key" />Змінити мій пароль</button>
      </div>

      {isOwner && (
        <form className="card invite-form" onSubmit={create}>
          <h3>Додати учасника</h3>
          <p className="muted small">Система створить акаунт і згенерує тимчасовий пароль. Надішліть запрошення будь-яким месенджером — листи на пошту не надсилаються.</p>
          <div className="invite-row">
            <input type="email" required placeholder="Логін (email)" value={email} onChange={e => setEmail(e.target.value)} aria-label="Логін (email)" />
            <input placeholder="Ім'я (необов'язково)" value={name} onChange={e => setName(e.target.value)} aria-label="Ім'я" />
            <select value={newRole} onChange={e => setNewRole(e.target.value as Role)} aria-label="Роль">
              <option value="editor">Редактор</option>
              <option value="viewer">Перегляд</option>
              <option value="owner">Власник</option>
            </select>
            <button className="btn primary" disabled={busy}><Icon name="plus" />{busy ? 'Створення…' : 'Створити'}</button>
          </div>
        </form>
      )}
      {err && <div className="notice err">{err}</div>}

      <div className="card">
        <h3>Учасники · {members.length}</h3>
        <ul className="member-list">
          {members.map(m => (
            <li key={m.user_id}>
              <span className="avatar">{(m.full_name || m.email)[0]?.toUpperCase()}</span>
              <div className="member-main">
                <b>{m.full_name || m.email}</b>
                {m.user_id === myId && <span className="muted small"> (ви)</span>}
                {m.full_name && <div className="muted small">{m.email}</div>}
                {isOwner && m.role !== 'owner' && (
                  <button className="link-btn small" onClick={() => setAccessFor(accessFor === m.user_id ? null : m.user_id)} aria-expanded={accessFor === m.user_id} title="Які запуски бачить учасник">
                    Доступ: {accessSummary(m.access_years, m.access_launches)}
                  </button>
                )}
                {!isOwner && m.user_id === myId && mine.limited && (
                  <div className="muted small">Ваш доступ: {accessSummary(mine.years, mine.launches)}</div>
                )}
                {isOwner && (
                  <button className="link-btn small" onClick={() => onOpenActivity(m.user_id)} title="Відкрити журнал дій учасника">
                    {lastSeen.has(m.user_id) ? `Активність: ${ago(lastSeen.get(m.user_id)!)}` : 'Активності ще немає'}
                  </button>
                )}
              </div>
              {isOwner && m.user_id !== myId ? (
                <div className="member-actions">
                  <select value={m.role} onChange={e => changeRole(m, e.target.value as Role)} aria-label="Роль">
                    <option value="owner">Власник</option>
                    <option value="editor">Редактор</option>
                    <option value="viewer">Перегляд</option>
                  </select>
                  <button className="btn ghost icon-only" title="Новий тимчасовий пароль" aria-label="Новий тимчасовий пароль" onClick={() => reset(m)}><Icon name="key" /></button>
                  <button className="btn ghost icon-only danger" title="Видалити" aria-label="Видалити" onClick={() => removeMember(m)}><Icon name="trash" /></button>
                </div>
              ) : (
                <span className={'role-badge role-' + m.role}>{roleLabel(m.role)}</span>
              )}
              {isOwner && accessFor === m.user_id && m.role !== 'owner' && (
                <AccessEditor member={m} years={years} onClose={() => setAccessFor(null)} onSaved={() => { setAccessFor(null); load() }} />
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="card muted small roles-help">
        <b>Ролі:</b> Власник — керує командою та даними; Редактор — додає та змінює запуски; Перегляд — лише читає дашборд і таблицю та скачує звіти.{isOwner && ' Редактору й перегляду можна обмежити доступ роками запуску або номерами запусків — кнопка «Доступ» під іменем. Усі дії учасників фіксуються в «Журналі».'}
      </div>

      {creds && <CredentialsModal creds={creds} onClose={() => setCreds(null)} />}
    </div>
  )
}

function AccessEditor({ member, years, onClose, onSaved }: { member: Member; years: number[]; onClose: () => void; onSaved: () => void }) {
  const had = (member.access_years?.length ?? 0) > 0 || (member.access_launches?.length ?? 0) > 0
  const [some, setSome] = useState(had)
  const [sel, setSel] = useState<number[]>(member.access_years ?? [])
  const [text, setText] = useState((member.access_launches ?? []).join(', '))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const allYears = [...new Set([...years, ...sel])].sort((a, b) => a - b)
  const who = member.full_name || member.email

  async function save() {
    setErr(null)
    let y: number[] = []
    let l: string[] = []
    if (some) {
      const p = parseLaunchList(text)
      if (p.bad.length) return setErr(`Не розпізнано: ${p.bad.join(', ')}. Номер — як у колонці «№»: 12 або Т7.`)
      y = [...sel].sort((a, b) => a - b)
      l = p.ok
      if (!y.length && !l.length) return setErr('Оберіть хоча б один рік або впишіть номери запусків.')
    }
    setBusy(true)
    const { error } = await supabase.from('workspace_members')
      .update({ access_years: y.length ? y : null, access_launches: l.length ? l : null }).eq('user_id', member.user_id)
    setBusy(false)
    if (error) setErr(error.message)
    else onSaved()
  }

  return (
    <div className="access-editor" role="group" aria-label={`Доступ: ${who}`}>
      <div className="seg">
        <button type="button" className={some ? '' : 'on'} aria-pressed={!some} onClick={() => setSome(false)}>Усі запуски</button>
        <button type="button" className={some ? 'on' : ''} aria-pressed={some} onClick={() => setSome(true)}>Лише вибрані</button>
      </div>
      {some && (
        <>
          <fieldset className="access-years">
            <legend className="muted small">Роки запуску</legend>
            {allYears.map(y => (
              <label key={y} className="access-year">
                <input type="checkbox" checked={sel.includes(y)} onChange={e => setSel(s => (e.target.checked ? [...s, y] : s.filter(x => x !== y)))} />
                {y}
              </label>
            ))}
          </fieldset>
          <label className="access-nums">
            <span className="muted small">Номери запусків через кому — як у колонці «№»</span>
            <input value={text} onChange={e => setText(e.target.value)} placeholder="Напр.: 12, 45, Т7" inputMode="text" autoComplete="off" />
          </label>
          <p className="muted small access-note">Видно запуски обраних років і запуски з переліку. Загальні витрати кабінетів і синхронізація всього простору учаснику з обмеженим доступом недоступні.</p>
        </>
      )}
      {err && <div className="notice err">{err}</div>}
      <div className="access-actions">
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Збереження…' : 'Зберегти доступ'}</button>
        <button className="btn ghost" onClick={onClose}>Скасувати</button>
      </div>
    </div>
  )
}

function CredentialsModal({ creds, onClose }: { creds: Credentials; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const text = inviteText(creds)
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* ignore */ }
  }
  return (
    <div className="modal-backdrop">
      <div className="login card creds" role="dialog" aria-label="Запрошення">
        <h2>{creds.isReset ? 'Новий тимчасовий пароль' : 'Учасника створено'}</h2>
        <p className="muted small" style={{ margin: 0 }}>Скопіюйте запрошення і надішліть людині. Пароль показується лише зараз — після закриття вікна його не можна буде переглянути (лише видати новий).</p>
        <dl className="creds-list">
          <dt>Логін</dt><dd><code>{creds.email}</code></dd>
          <dt>Тимчасовий пароль</dt><dd><code className="pw">{creds.password}</code></dd>
        </dl>
        <pre className="invite-text">{text}</pre>
        <div className="creds-actions">
          <button className="btn primary" onClick={copy}><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Скопійовано' : 'Скопіювати запрошення'}</button>
          {canShare && <button className="btn" onClick={() => navigator.share({ text }).catch(() => {})}><Icon name="share" />Поділитися</button>}
          <button className="btn ghost" onClick={onClose}>Готово</button>
        </div>
      </div>
    </div>
  )
}
