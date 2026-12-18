import { supabase } from '../supabase'
import { eventTimeSource, fmtDate, fmtMoney, launchNo } from './format'
import { baseCurrency } from './money'
import { PAY_LABEL, type PayStatus } from './payments'
import { accessSummary } from './myAccess'

/** Дії, які фіксує клієнт (решту пишуть тригери бази та edge-функції). */
export type ClientAction = 'auth.login' | 'app.open' | 'password.change' | 'report.download' | 'report.view' | 'export.csv' | 'export.xlsx' | 'export.pdf'

/** Запис у журнал дій. Не блокує інтерфейс і не показує помилок — журнал не повинен заважати роботі. */
export function logActivity(action: ClientAction, launchId: number | null = null, details: Record<string, unknown> = {}) {
  void supabase.rpc('log_activity', { p_action: action, p_launch_id: launchId, p_details: details }).then(({ error }) => {
    if (error) console.warn('activity log:', error.message)
  })
}

const LOGIN_FLAG = 'act-login'
const OPEN_FLAG = 'act-open:'

/** Позначка після входу паролем: перший запис сесії буде «Вхід», а не «Відкриття застосунку». */
export function markLogin() {
  try {
    sessionStorage.setItem(LOGIN_FLAG, '1')
  } catch { /* ignore */ }
}

/** Один запис на вкладку браузера: вхід або відкриття застосунку з уже збереженою сесією. */
export function logSessionStart(userId: string) {
  try {
    if (sessionStorage.getItem(OPEN_FLAG + userId)) return
    const login = sessionStorage.getItem(LOGIN_FLAG) === '1'
    sessionStorage.setItem(OPEN_FLAG + userId, '1')
    sessionStorage.removeItem(LOGIN_FLAG)
    logActivity(login ? 'auth.login' : 'app.open')
  } catch {
    logActivity('app.open')
  }
}

export interface ActivityRow {
  id: number
  at: string
  user_id: string | null
  actor_email: string | null
  action: string
  launch_id: number | null
  details: ActivityDetails
}

export interface LaunchSnap { row_no: number; source: string; event_name: string | null; city: string | null; event_date: string | null }

/** Зміна витрат по одній події під час оновлення з Meta. */
/** currency — валюта кабінету групи (у старих записах журналу її немає: тоді основна валюта). */
export interface SpendChange extends LaunchSnap { id: number; from: number | null; to: number; currency?: string }
export interface SpendFailure { id: string; error: string; launches: (LaunchSnap & { id: number })[] }
/** Зміна статусу групи в кабінеті Meta під час оновлення. */
export interface StatusChange extends LaunchSnap { id: number; from: string | null; to: string }

/** Міні-звіт оновлення витрат (відповідь refresh-spend і запис у журналі). */
export interface SpendReport {
  from: string
  checked: number
  adsets: number
  updated: number
  no_impressions: number
  total: number
  delta: number
  changes: SpendChange[]
  /** валюта total і delta (основна валюта простору) */
  currency?: string
  failed: SpendFailure[]
  status_updated?: number
  status_changes?: StatusChange[]
  dates_updated?: number
  /** Денна статистика встигла не для всіх груп — частину дат не оновлено */
  dates_incomplete?: boolean
  synced_at: string
  /** cron — щоденне оновлення о 9:00, manual — кнопка «Оновити витрати» */
  mode?: 'cron' | 'manual'
}

/** Підсумок по одній таблиці під час синхронізації. */
export interface SyncSheet {
  key: 'main' | 'teatr'
  label: string
  url: string
  ok: boolean
  error: string | null
  rows?: number
  last_row?: number
  added: number
  filled: number
  duplicates?: number
}
export interface SyncFilled extends LaunchSnap { id: number; fields: string[] }
/** Звіт синхронізації з робочими таблицями (відповідь sync-sheets і запис у журналі). */
export interface SyncReport {
  sheets: SyncSheet[]
  added: LaunchSnap[]
  filled: SyncFilled[]
  added_count?: number
  filled_count?: number
  synced_at: string
}

export interface ActivityDetails {
  launch?: LaunchSnap
  changes?: Record<string, { from: unknown; to: unknown }> | SpendChange[]
  file_name?: string
  email?: string
  role?: string
  from?: unknown
  to?: unknown
  full_name?: string | null
  rows?: number
  file?: string
  checked?: number
  updated?: number
  failed?: number
  total?: number
  delta?: number
  failed_items?: SpendFailure[]
  status_updated?: number
  dates_updated?: number
  status_changes?: StatusChange[]
  [k: string]: unknown
}

export interface ActivitySummary {
  user_id: string | null
  actor_email: string | null
  last_at: string
  total: number
  logins: number
  launch_changes: number
  report_uploads: number
  report_reads: number
  exports: number
}

export type ActionGroup = 'access' | 'launches' | 'reports' | 'export' | 'team'

export const ACTIONS: Record<string, { label: string; group: ActionGroup; icon: 'key' | 'plus' | 'table' | 'trash' | 'upload' | 'download' | 'eye' | 'refresh' | 'users' | 'login' }> = {
  'auth.login': { label: 'Вхід у систему', group: 'access', icon: 'login' },
  'app.open': { label: 'Відкриття застосунку', group: 'access', icon: 'login' },
  'password.change': { label: 'Зміна власного пароля', group: 'access', icon: 'key' },
  'launch.create': { label: 'Створення запуску', group: 'launches', icon: 'plus' },
  'launch.update': { label: 'Зміна запуску', group: 'launches', icon: 'table' },
  'launch.delete': { label: 'Видалення запуску', group: 'launches', icon: 'trash' },
  'spend.refresh': { label: 'Оновлення витрат з Meta', group: 'launches', icon: 'refresh' },
  'sheets.sync': { label: 'Синхронізація з таблицями', group: 'launches', icon: 'table' },
  'sales.sync': { label: 'Оновлення продажів квитків', group: 'launches', icon: 'refresh' },
  'stats.refresh': { label: 'Оновлення графіків витрат по днях', group: 'launches', icon: 'refresh' },
  'event_time.sync': { label: 'Оновлення часу подій', group: 'launches', icon: 'refresh' },
  'event_venue.sync': { label: 'Оновлення місць проведення', group: 'launches', icon: 'refresh' },
  'adset.pause': { label: 'Вимкнення групи в Meta', group: 'launches', icon: 'refresh' },
  'adset.activate': { label: 'Увімкнення групи в Meta', group: 'launches', icon: 'refresh' },
  'ad.pause': { label: 'Вимкнення оголошення в Meta', group: 'launches', icon: 'refresh' },
  'ad.activate': { label: 'Увімкнення оголошення в Meta', group: 'launches', icon: 'refresh' },
  'report.upload': { label: 'Завантаження звіту', group: 'reports', icon: 'upload' },
  'report.delete': { label: 'Видалення звіту', group: 'reports', icon: 'trash' },
  'report.download': { label: 'Скачування звіту', group: 'reports', icon: 'download' },
  'report.view': { label: 'Перегляд звіту', group: 'reports', icon: 'eye' },
  'export.csv': { label: 'Експорт у CSV', group: 'export', icon: 'download' },
  'export.xlsx': { label: 'Експорт у Excel', group: 'export', icon: 'download' },
  'export.pdf': { label: 'Експорт у PDF', group: 'export', icon: 'download' },
  'member.create': { label: 'Додавання учасника', group: 'team', icon: 'users' },
  'member.role': { label: 'Зміна ролі учасника', group: 'team', icon: 'users' },
  'member.access': { label: 'Зміна доступу учасника', group: 'team', icon: 'users' },
  'member.reset_password': { label: 'Новий тимчасовий пароль', group: 'team', icon: 'key' },
  'member.delete': { label: 'Видалення учасника', group: 'team', icon: 'trash' },
}

export const GROUPS: { id: ActionGroup; label: string }[] = [
  { id: 'access', label: 'Входи' },
  { id: 'launches', label: 'Запуски' },
  { id: 'reports', label: 'Звіти' },
  { id: 'export', label: 'Експорт' },
  { id: 'team', label: 'Команда' },
]

export const actionsOf = (g: ActionGroup) => Object.keys(ACTIONS).filter(a => ACTIONS[a].group === g)

const ROLE_LABEL: Record<string, string> = { owner: 'Власник', editor: 'Редактор', viewer: 'Перегляд' }
export const roleName = (r: unknown) => ROLE_LABEL[String(r)] ?? String(r ?? '—')

/** Назви полів запуску для показу змін. */
export const FIELD_LABELS: Record<string, string> = {
  row_no: '№',
  campaign_type: 'Тип РК',
  task_date: 'Задача на запуск',
  start_date: 'Старт РК',
  event_date: 'Дата події',
  event_time: 'Час події',
  event_time_source: 'Джерело часу події',
  event_name: 'Назва події',
  city: 'Місто',
  venue: 'Місце проведення',
  venue_id: 'Зал (довідник)',
  venue_source: 'Джерело місця проведення',
  hall_capacity: 'Ємність залу',
  event_url: 'URL події',
  adset_id: 'ID групи',
  ads_manager_url: 'Ads Manager',
  status: 'Статус',
  daily_budget: 'Добовий бюджет',
  total_budget: 'Загальний бюджет',
  budget_note: 'Уточнення бюджету',
  note: 'Примітка',
  creative_link: 'Посилання на крео',
  is_launched: 'Запуск',
  is_reported: 'Звіт',
  brief: 'Завдання на запуск',
  ad_text: 'Текст оголошення',
  headline: 'Заголовок',
  meta_status: 'Статус групи у Meta',
  meta_ad_link: 'Посилання в оголошенні',
  first_impression_date: 'Перший день з показами',
  last_impression_date: 'Останній день з показами',
  spent_usd: 'Витрачено',
  meta_comment: 'Примітка (Meta)',
  source: 'Таблиця',
  pay_rate: 'Ставка за запуск',
  pay_status: 'Оплата',
  pay_invoice: 'Рахунок',
  pay_invoiced_at: 'Рахунок виставлено',
  pay_paid_at: 'Оплачено',
}

const MONEY = new Set(['daily_budget', 'total_budget', 'spent_usd'])

export function fmtValue(field: string, v: unknown, currency?: string): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'так' : 'ні'
  // Журнал зберігає суми у валюті кабінету — показуємо їх як є, без перерахунку
  if (MONEY.has(field)) return fmtMoney(Number(v), currency ?? baseCurrency())
  if (field === 'event_time_source') return eventTimeSource(String(v))
  if (field === 'venue_source') return v === 'site' ? 'сайт karabas.com' : v === 'manual' ? 'вручну' : String(v)
  if (field === 'pay_status') return PAY_LABEL[v as PayStatus] ?? String(v)
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return fmtDate(v)
  return String(v)
}

export function launchLabel(d: ActivityDetails): string | null {
  return d.launch ? snapLabel(d.launch) : null
}

export function snapLabel(l: LaunchSnap): string {
  return [`№${launchNo(l)}`, l.event_name, l.city, l.event_date ? fmtDate(l.event_date) : null].filter(Boolean).join(' · ')
}

/** Короткий опис змісту дії (без самої назви дії). */
export function describe(r: ActivityRow): string | null {
  const d = r.details ?? {}
  switch (r.action) {
    case 'launch.update': {
      const keys = Object.keys(d.changes ?? {})
      return keys.length ? keys.map(k => FIELD_LABELS[k] ?? k).join(', ') : null
    }
    case 'report.upload':
    case 'report.delete':
    case 'report.download':
    case 'report.view':
      return d.file_name ?? null
    case 'export.csv':
    case 'export.xlsx':
    case 'export.pdf':
      return [d.rows !== undefined ? `${d.rows} рядк.` : null, d.file].filter(Boolean).join(' · ') || null
    case 'spend.refresh':
      if (d.checked === undefined) return null
      return [
        d.mode === 'cron' ? 'щоденне оновлення о 9:00' : null,
        `перевірено ${d.checked}`,
        `змінено ${d.updated ?? 0}`,
        d.delta ? `${d.delta > 0 ? '+' : '−'}${fmtMoney(Math.abs(d.delta))}` : null,
        d.status_updated ? `статусів ${d.status_updated}` : null,
        d.dates_updated ? `дат показів ${d.dates_updated}` : null,
        d.failed ? `не знайдено груп: ${d.failed}` : null,
      ].filter(Boolean).join(', ')
    case 'stats.refresh':
      if (d.launches === undefined) return null
      return [
        d.mode === 'cron' ? 'щоденне оновлення о 9:00' : null,
        `карток ${d.launches}`,
        `днів ${Number(d.days ?? 0).toLocaleString('uk-UA')}`,
        d.failed_adsets ? `помилок по групах ${d.failed_adsets}` : null,
        d.skipped_adsets ? `не встигло ${d.skipped_adsets}` : null,
      ].filter(Boolean).join(', ')
    case 'sheets.sync': {
      const sh = (d.sheets ?? []) as SyncSheet[]
      if (!sh.length) return null
      return [
        d.mode === 'cron' ? 'щоденна синхронізація о 9:00' : null,
        `додано ${d.added_count ?? 0}`,
        `доповнено ${d.filled_count ?? 0}`,
        d.overwrite_from ? `перезаписано з таблиць ${d.overwritten_count ?? 0} (старт РК від ${String(d.overwrite_from).split('-').reverse().join('.')})` : null,
        ...sh.filter(s => !s.ok).map(s => `${s.label}: ${s.error ?? 'помилка'}`),
      ].filter(Boolean).join(', ')
    }
    case 'sales.sync':
      if (d.mode === 'launch') {
        const one = d.launch as { qty: number; from: number | null } | null | undefined
        return one ? `оновлено одну подію: разом у звіті ${Number(one.qty).toLocaleString('uk-UA')} шт${one.from != null && one.from !== one.qty ? ` (було ${Number(one.from).toLocaleString('uk-UA')})` : ''}` : 'подію не знайдено у звіті продажів'
      }
      if (d.linked_count === undefined) return null
      return [
        d.mode === 'cron' ? 'щоденне оновлення о 9:00' : null,
        `прив’язано ${d.linked_count}`,
        d.moved_count ? `з іншою датою ${d.moved_count}` : null,
        d.report_total !== undefined ? `у звіті ${Number(d.report_total).toLocaleString('uk-UA')} шт` : null,
        d.unmatched_count ? `без запуску ${d.unmatched_count}` : null,
        d.snapshots ? `знімків продажів на день ${d.snapshots}` : null,
      ].filter(Boolean).join(', ')
    case 'event_time.sync': {
      if (d.found === undefined) return null
      const bs = (d.by_source ?? {}) as Record<string, number>
      const parts = [['sheet', 'з таблиці'], ['site', 'з сайту'], ['sales', 'зі звіту']].filter(([k]) => bs[k]).map(([k, t]) => `${t} ${bs[k]}`)
      return [`знайдено ${d.found}`, `оновлено ${d.updated ?? 0}`, parts.length ? parts.join(', ') : null, d.missing ? `без часу ${d.missing}` : null].filter(Boolean).join(' · ')
    }
    case 'event_venue.sync':
      if (d.found === undefined) return null
      return [d.mode === 'cron' ? 'щоденне оновлення' : null, `знайдено ${d.found}`, `оновлено ${d.updated ?? 0}`, d.with_capacity !== undefined ? `з ємністю залу ${d.with_capacity}` : null, d.missing ? `без місця ${d.missing}` : null].filter(Boolean).join(' · ')
    case 'adset.pause':
    case 'adset.activate':
      return [d.adset_id ? `група ${d.adset_id}` : null, d.from || d.to ? `${d.from ?? '—'} → ${d.to ?? '—'}` : null].filter(Boolean).join(' · ') || null
    case 'ad.pause':
    case 'ad.activate':
      return [d.ad_name ? `«${d.ad_name}»` : null, d.ad_id ? `оголошення ${d.ad_id}` : null, d.adset_id ? `група ${d.adset_id}` : null,
        d.from || d.to ? `${d.from ?? '—'} → ${d.to ?? '—'}` : null].filter(Boolean).join(' · ') || null
    case 'member.create':
      return `${d.full_name ? d.full_name + ' · ' : ''}${d.email ?? ''} · ${roleName(d.role)}`
    case 'member.role':
      return `${d.email ?? ''}: ${roleName(d.from)} → ${roleName(d.to)}`
    case 'member.access':
      return `${d.email ?? ''}: ${accessSummary(d.years as number[] | undefined, d.launches as string[] | undefined)}`
    case 'member.reset_password':
    case 'member.delete':
      return d.email ?? null
    default:
      return null
  }
}

/** «щойно», «5 хв тому», «3 год тому», «вчора», «4 дн тому». */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'щойно'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} хв тому`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} год тому`
  const days = Math.round(h / 24)
  return days === 1 ? 'вчора' : `${days} дн тому`
}
