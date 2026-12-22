export type Role = 'owner' | 'editor' | 'viewer'

export interface Launch {
  id: number
  row_no: number
  campaign_type: string | null
  task_date: string | null
  start_date: string | null
  event_date: string | null
  event_name: string | null
  city: string | null
  event_url: string | null
  adset_id: string | null
  /** Кабінет Meta групи — визначає сервер (таблиця adset_accounts). */
  ad_account_id?: string | null
  ads_manager_url: string | null
  status: string
  daily_budget: number | null
  total_budget: number | null
  budget_note: string | null
  note: string | null
  creative_link: string | null
  is_launched: boolean
  is_reported: boolean
  brief: string | null
  ad_text: string | null
  headline: string | null
  meta_status: string | null
  meta_ad_link: string | null
  first_impression_date: string | null
  last_impression_date: string | null
  /** Планове завершення групи за розкладом Meta (end_time). */
  adset_end: string | null
  spent_usd: number | null
  spent_synced_at: string | null
  /** Продаж білетів факт: «Разом, шт» зі звіту продажів Karabas (продано + у реалізації). */
  tickets_sold: number | null
  tickets_detail: TicketsDetail | null
  tickets_synced_at: string | null
  /** Час початку події «19:00» (кілька сеансів через кому). */
  event_time: string | null
  /** Звідки час: sheet — таблиця teatr.org, site — сторінка karabas.com, sales — звіт продажів, manual — вручну. */
  event_time_source: 'sheet' | 'site' | 'sales' | 'manual' | null
  /** Місце проведення («Палац культури …»): з сайту karabas.com або вручну. */
  venue?: string | null
  /** Зал із довідника venues, якщо його знайдено за назвою й містом. */
  venue_id?: number | null
  venue_source?: 'site' | 'manual' | null
  /** Ємність залу, місць: з довідника venues або вручну. */
  hall_capacity?: number | null
  meta_comment: string | null
  /** Оплата за запуск (якщо оплати увімкнено в «Налаштуваннях»): ставка у валюті оплат; null — за замовчуванням. */
  pay_rate: number | null
  /** null — «авто»: до оплати, щойно запуск відбувся; free — без оплати. */
  pay_status: 'unpaid' | 'invoiced' | 'paid' | 'free' | null
  /** Рахунок, яким виставлено оплату («№12 від 08.10») — об’єднує запуски. */
  pay_invoice: string | null
  pay_invoiced_at: string | null
  pay_paid_at: string | null
  /** Лише в застосунку: справжні суми у валюті кабінету, якщо показуємо в іншій валюті (див. lib/money). */
  native?: { currency: string; spent_usd: number | null; daily_budget: number | null; total_budget: number | null }
  source: string
  year: number
  created_at: string
  updated_at: string
}

/** Рядки звіту продажів Karabas, прив’язані до запуску (заповнює sync-sales). */
export interface TicketsDetail {
  /** date — збіг за датою й містом; moved — подію перенесено, дата у звіті інша */
  by: 'date' | 'moved'
  report_date: string
  sold: number
  reserved: number
  sum: number
  currency: string
  /** report — № звіту в списку звітів продажів (з якого взято рядок) */
  sessions: { title: string; session: string; date: string; time: string | null; city: string; organizer: string; sold: number; reserved: number; qty: number; sum: number; report?: number }[]
}

/** Знімок продажів на день (launch_ticket_snapshots): «Разом, шт» на момент оновлення. */
export interface TicketSnapshot {
  day: string
  tickets_sold: number
  sold: number
  reserved: number
  sum: number
  /** cron — щодня о 9:00; manual — кнопка над таблицею; launch — кнопка в картці події */
  source: 'cron' | 'manual' | 'launch'
  taken_at: string
}

export interface Venue {
  id: number
  name: string
  city: string
  country: string | null
  capacity: number | null
  address?: string | null
}

export type LaunchDraft = Partial<Omit<Launch, 'id' | 'created_at' | 'updated_at'>>

export interface LaunchReport {
  id: number
  launch_id: number | null
  file_name: string
  storage_path: string
  mime_type: string
  size_bytes: number | null
  period_start: string | null
  period_end: string | null
  ongoing: boolean
  spent_usd: number | null
  is_mobile: boolean
  created_at: string
}

export interface Member {
  user_id: string
  email: string
  full_name: string | null
  role: Role
  created_at: string
  /** Обмеження доступу: роки запуску та/або номери запусків; обидва порожні — повний доступ */
  access_years?: number[] | null
  access_launches?: string[] | null
}

export const STATUSES = ['в показе', 'стоп'] as const
