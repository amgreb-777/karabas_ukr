import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import type { Role } from './types'
import { useLaunches } from './lib/useLaunches'
import { useReports } from './lib/useReports'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Launches, { type LaunchesIntent } from './pages/Launches'
import LaunchCard from './pages/LaunchCard'
import Team from './pages/Team'
import Activity from './pages/Activity'
import Dynamics from './pages/Dynamics'
import Analytics from './pages/Analytics'
import Help from './pages/Help'
import Settings from './pages/Settings'
// Мапа з геоданими завантажується лише при відкритті вкладки
const SalesMap = lazy(() => import('./pages/SalesMap'))
import { logSessionStart } from './lib/activity'
import SetPassword from './pages/SetPassword'
import { Icon } from './components/Icon'
import { THEME_LABEL, useTheme } from './lib/theme'
import CurrencySwitch from './components/CurrencySwitch'
import Logo from './components/Logo'
import TabsNav from './components/TabsNav'

type Tab = 'dashboard' | 'dynamics' | 'analytics' | 'map' | 'launches' | 'team' | 'activity' | 'settings' | 'help'
const TABS: { id: Tab; label: string; short?: string; icon: Parameters<typeof Icon>[0]['name'] }[] = [
  { id: 'dashboard', label: 'Дашборд', icon: 'chart' },
  { id: 'dynamics', label: 'Динаміка помісячно', short: 'Динаміка', icon: 'trend' },
  { id: 'analytics', label: 'Аналітика', icon: 'pie' },
  { id: 'map', label: 'Мапа продажів і реклами', short: 'Мапа', icon: 'map' },
  { id: 'launches', label: 'Запуски', icon: 'table' },
  { id: 'team', label: 'Команда', icon: 'users' },
  { id: 'activity', label: 'Журнал', icon: 'activity' },
  { id: 'settings', label: 'Налаштування', short: 'Налашт.', icon: 'settings' },
  { id: 'help', label: 'Довідка', icon: 'help' },
]
/** На телефоні довідка відкривається кнопкою «?» у шапці, а не з нижнього меню */
const DESKTOP_ONLY_TABS: Tab[] = ['help']
/** Журнал дій і налаштування бачить лише власник */
const OWNER_TABS: Tab[] = ['activity', 'settings']

function readTab(): Tab {
  const h = window.location.hash.replace('#', '')
  if (readCard() !== null) return 'launches'
  return (TABS.find(t => t.id === h)?.id ?? 'dashboard') as Tab
}
/** Картка запуску: #launch/123 */
function readCard(): number | null {
  const m = window.location.hash.match(/^#launch\/(\d+)$/)
  return m ? Number(m[1]) : null
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [role, setRole] = useState<Role | null | undefined>(undefined)
  const [tab, setTab] = useState<Tab>(readTab)
  const [cardId, setCardId] = useState<number | null>(readCard)
  const cardFromList = useRef(false)
  const [changingPw, setChangingPw] = useState(false)
  const [intent, setIntent] = useState<LaunchesIntent | null>(null)
  const [activityUser, setActivityUser] = useState<string>('')
  const ui = useTheme(session?.user.id)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    // Прокрутка списку запусків, щоб повернутися на те ж місце після картки
    let listScroll = 0
    const onHash = () => {
      const card = readCard()
      setTab(readTab())
      setCardId(prev => {
        if (card !== null && prev === null) {
          listScroll = window.scrollY
          cardFromList.current = true
        }
        if (card === null && prev !== null) requestAnimationFrame(() => window.scrollTo({ top: listScroll }))
        else if (card !== null && card !== prev) window.scrollTo({ top: 0 })
        return card
      })
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      sub.subscription.unsubscribe()
      window.removeEventListener('hashchange', onHash)
    }
  }, [])

  useEffect(() => {
    if (!session) {
      setRole(undefined)
      return
    }
    supabase.rpc('my_role').then(({ data }) => setRole((data as Role | null) ?? null))
  }, [session])

  const enabled = !!session && !!role && !session.user.user_metadata?.must_change_password
  const data = useLaunches(enabled)
  const reports = useReports(enabled)
  const userId = session?.user.id
  useEffect(() => {
    if (enabled && userId) logSessionStart(userId)
  }, [enabled, userId])

  const themeBtn = (
    <button
      className="btn ghost icon-only theme-btn"
      title={`Тема: ${THEME_LABEL[ui.theme]}. Натисніть — ${THEME_LABEL[ui.next]}`}
      aria-label={`Тема: ${THEME_LABEL[ui.theme]}. Перемкнути на ${THEME_LABEL[ui.next]}`}
      onClick={ui.cycle}
    >
      <Icon name={ui.theme === 'light' ? 'moon' : 'sun'} />
    </button>
  )

  if (!ready) return <div className="splash"><div className="spinner" /></div>
  if (!session) return <><div className="corner-theme">{themeBtn}</div><Login /></>
  if (session.user.user_metadata?.must_change_password) return <SetPassword forced onDone={() => supabase.auth.refreshSession()} />
  if (role === undefined) return <div className="splash"><div className="spinner" /></div>

  const go = (t: Tab, i: LaunchesIntent | null = null) => {
    setIntent(i)
    setCardId(null)
    window.location.hash = t
    setTab(t)
    window.scrollTo({ top: 0 })
  }
  const email = session.user.email ?? ''
  const canEdit = role === 'owner' || role === 'editor'
  const tabs = TABS.filter(t => !OWNER_TABS.includes(t.id) || role === 'owner')
  const current: Tab = tabs.some(t => t.id === tab) ? tab : 'dashboard'

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <div className="brand-text">
            <strong>Карабас</strong>
            <span>Запуски РК</span>
          </div>
        </div>
        <TabsNav active={current}>
          {tabs.map(t => (
            <button key={t.id} className={'tab' + (current === t.id ? ' active' : '')} onClick={() => go(t.id)}>
              <Icon name={t.icon} />
              <span className={t.short ? 'tab-full' : undefined}>{t.label}</span>
              {t.short && <span className="tab-short">{t.short}</span>}
            </button>
          ))}
        </TabsNav>
        <div className="user">
          <span className="user-email" title={email}>{email}</span>
          {role && <span className={'role-badge role-' + role}>{roleLabel(role)}</span>}
          {role && <CurrencySwitch />}
          <button className={'btn ghost icon-only help-btn' + (current === 'help' ? ' active' : '')} title="Довідка та часті запитання" aria-label="Довідка та часті запитання" onClick={() => go('help')}>
            <Icon name="help" />
          </button>
          {themeBtn}
          <button className="btn ghost icon-only" title="Змінити пароль" aria-label="Змінити пароль" onClick={() => setChangingPw(true)}>
            <Icon name="key" />
          </button>
          <button className="btn ghost icon-only" title="Вийти" aria-label="Вийти" onClick={() => supabase.auth.signOut()}>
            <Icon name="logout" />
          </button>
        </div>
      </header>

      <main className="content">
        {role === null ? (
          <div className="empty-state card">
            <h2>Немає доступу до робочого простору</h2>
            <p>Ви увійшли як <b>{email}</b>, але вас ще не додали до команди. Попросіть власника простору додати вас у розділі «Команда».</p>
          </div>
        ) : data.error ? (
          <div className="empty-state card"><h2>Помилка завантаження</h2><p>{data.error}</p><button className="btn" onClick={data.reload}>Спробувати ще</button></div>
        ) : current === 'dashboard' ? (
          <Dashboard rows={data.rows} loading={data.loading} onOpenLaunches={i => go('launches', i ?? null)} />
        ) : current === 'dynamics' ? (
          <Dynamics launches={data.rows} />
        ) : current === 'analytics' ? (
          <Analytics />
        ) : current === 'map' ? (
          <Suspense fallback={<div className="splash inline"><div className="spinner" /></div>}>
            <SalesMap rows={data.rows} loading={data.loading} />
          </Suspense>
        ) : current === 'launches' ? (
          <>
            {cardId !== null && (
              <LaunchCard
                key={cardId}
                launch={data.rows.find(r => r.id === cardId)}
                allLaunches={data.rows}
                loading={data.loading}
                reports={reports}
                canEdit={canEdit}
                onBack={() => {
                  // Повернення назад зберігає фільтри й прокрутку списку
                  if (cardFromList.current) history.back()
                  else window.location.hash = 'launches'
                }}
                onEdit={id => { setIntent({ openId: id }); window.location.hash = 'launches' }}
                onChanged={data.reload}
              />
            )}
            {/* Список лишається змонтованим під карткою, щоб не губити фільтри */}
            <div hidden={cardId !== null}>
              <Launches {...data} reports={reports} intent={intent} canEdit={canEdit} />
            </div>
          </>
        ) : current === 'help' ? (
          <Help onGo={t => go(t)} isOwner={role === 'owner'} />
        ) : current === 'settings' ? (
          <Settings />
        ) : current === 'activity' ? (
          <Activity myId={session.user.id} user={activityUser} onUserChange={setActivityUser} onOpenLaunch={id => go('launches', { openId: id })} />
        ) : (
          <Team role={role} myId={session.user.id} onChangePassword={() => setChangingPw(true)} onOpenActivity={uid => { setActivityUser(uid); go('activity') }} />
        )}
      </main>

      {changingPw && <SetPassword onDone={() => setChangingPw(false)} onCancel={() => setChangingPw(false)} />}

      <nav className="bottom-nav" aria-label="Розділи">
        {tabs.filter(t => !DESKTOP_ONLY_TABS.includes(t.id)).map(t => (
          <button key={t.id} className={current === t.id ? 'active' : ''} onClick={() => go(t.id)}>
            <Icon name={t.icon} />
            <span>{t.short ?? t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

export function roleLabel(r: Role) {
  return r === 'owner' ? 'Власник' : r === 'editor' ? 'Редактор' : 'Перегляд'
}
