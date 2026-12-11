import { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import type { Launch } from '../types'
import { convert, displayCurrency, fmtMoney, loadRates } from './money'

/** Статус оплати в базі; null — «авто»: до оплати, щойно запуск відбувся. */
export type PayStatus = 'unpaid' | 'invoiced' | 'paid' | 'free'
/** Фактичний стан: none — ще не запущено й статус не вказано (не рахується до оплати). */
export type PayState = PayStatus | 'none'

export interface PaymentsConfig {
  enabled: boolean
  /** Ставка за один запуск за замовчуванням (у валюті оплат) */
  rate: number | null
  currency: string
}

const DEFAULT: PaymentsConfig = { enabled: false, rate: null, currency: 'EUR' }

export const PAY_LABEL: Record<PayState, string> = {
  none: 'ще не запущено',
  unpaid: 'не оплачено',
  invoiced: 'рахунок виставлено',
  paid: 'оплачено',
  free: 'без оплати',
}
/** Короткі мітки для таблиці */
export const PAY_SHORT: Record<PayState, string> = {
  none: '—',
  unpaid: 'не оплачено',
  invoiced: 'рахунок',
  paid: 'оплачено',
  free: 'без оплати',
}

type PayFields = Pick<Launch, 'pay_status' | 'pay_rate' | 'is_launched' | 'first_impression_date'> & {
  spent_usd?: number | null; pay_paid_at?: string | null; pay_invoiced_at?: string | null
}

export function payState(r: PayFields): PayState {
  if (r.pay_status) return r.pay_status
  // Запуск відбувся: відмічено «Запуск», є покази або витрати
  return r.is_launched || r.first_impression_date || (r.spent_usd ?? 0) > 0 ? 'unpaid' : 'none'
}

/** Сума за запуск у валюті оплат (у ній задано ставки): власна ставка або ставка за замовчуванням; «без оплати» — 0. */
export function payAmountNative(r: PayFields, cfg: PaymentsConfig): number {
  if (payState(r) === 'free') return 0
  return r.pay_rate ?? cfg.rate ?? 0
}

/** Сума за запуск у валюті показу: за курсом НБУ на день оплати, інакше на день рахунку, інакше — останнім курсом.
 *  NaN — курсів ще немає (fmtPay покаже «…»). */
export function payAmount(r: PayFields, cfg: PaymentsConfig): number {
  const a = payAmountNative(r, cfg)
  return a ? convert(a, cfg.currency, r.pay_paid_at ?? r.pay_invoiced_at ?? null) : a
}

/** Сума оплат у валюті показу (усі суми з payAmount / paySums / invoicesOf уже перераховані). */
export const fmtPay = (n: number | null | undefined, _cfg?: PaymentsConfig) => fmtMoney(n)
/** Ставка у валюті оплат — як її задано в «Налаштуваннях» чи в запуску. */
export const fmtPayNative = (n: number | null | undefined, cfg: PaymentsConfig) => fmtMoney(n, cfg.currency)

/** Підсумки по запусках: скільки до оплати, у виставлених рахунках і вже оплачено. */
export function paySums(rows: PayFields[], cfg: PaymentsConfig) {
  const s = { unpaid: { n: 0, sum: 0 }, invoiced: { n: 0, sum: 0 }, paid: { n: 0, sum: 0 }, noRate: 0 }
  for (const r of rows) {
    const st = payState(r)
    if (st === 'none' || st === 'free') continue
    const a = payAmount(r, cfg)
    if (!a) s.noRate++
    s[st].n++
    s[st].sum += a
  }
  return s
}

/** Рахунки: запуски, згруповані за назвою рахунку (без назви — за датою виставлення). */
export interface Invoice { key: string; label: string; date: string | null; paidAt: string | null; launches: Launch[]; sum: number; paid: boolean }
export function invoicesOf(rows: Launch[], cfg: PaymentsConfig): Invoice[] {
  const m = new Map<string, Invoice>()
  for (const r of rows) {
    const st = payState(r)
    if (st !== 'invoiced' && st !== 'paid') continue
    const label = r.pay_invoice?.trim() || (r.pay_invoiced_at ? `Рахунок від ${r.pay_invoiced_at.split('-').reverse().join('.')}` : 'Без рахунку')
    const key = `${st}|${label}`
    let inv = m.get(key)
    if (!inv) m.set(key, (inv = { key, label, date: r.pay_invoiced_at, paidAt: r.pay_paid_at, launches: [], sum: 0, paid: st === 'paid' }))
    inv.launches.push(r)
    inv.sum += payAmount(r, cfg)
    if (r.pay_invoiced_at && (!inv.date || r.pay_invoiced_at < inv.date)) inv.date = r.pay_invoiced_at
    if (r.pay_paid_at && (!inv.paidAt || r.pay_paid_at > inv.paidAt)) inv.paidAt = r.pay_paid_at
  }
  return [...m.values()].sort((a, b) => Number(a.paid) - Number(b.paid) || (b.date ?? '').localeCompare(a.date ?? ''))
}

// ---- налаштування оплат (workspace_config.payments) ----

let cache: PaymentsConfig | null = null
let pending: Promise<PaymentsConfig> | null = null
const listeners = new Set<(c: PaymentsConfig) => void>()

function normalize(v: unknown): PaymentsConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<PaymentsConfig>
  const rate = o.rate == null || o.rate === ('' as unknown) ? null : Number(o.rate)
  return {
    enabled: !!o.enabled,
    rate: rate != null && Number.isFinite(rate) && rate >= 0 ? rate : null,
    currency: typeof o.currency === 'string' && /^[A-Z]{3}$/.test(o.currency) ? o.currency : 'EUR',
  }
}

export function reloadPayments(): Promise<PaymentsConfig> {
  pending = (async () => {
    const { data, error } = await supabase.from('workspace_config').select('value').eq('key', 'payments').maybeSingle()
    // Таблиці ще немає (стара база) — оплати просто вимкнені
    cache = error ? { ...DEFAULT } : normalize(data?.value)
    listeners.forEach(f => f(cache!))
    return cache
  })().finally(() => { pending = null })
  return pending
}

export async function savePayments(cfg: PaymentsConfig): Promise<void> {
  const value = normalize(cfg)
  const { error } = await supabase.from('workspace_config').upsert({ key: 'payments', value, updated_at: new Date().toISOString() })
  if (error) throw new Error(error.message)
  cache = value
  listeners.forEach(f => f(value))
}

/** Налаштування оплат; поки не завантажені — вимкнено. */
export function usePayments(): PaymentsConfig {
  const [cfg, setCfg] = useState<PaymentsConfig>(cache ?? DEFAULT)
  useEffect(() => {
    listeners.add(setCfg)
    if (!cache && !pending) reloadPayments().catch(() => {})
    else if (cache) setCfg(cache)
    return () => { listeners.delete(setCfg) }
  }, [])
  // Оплати в іншій валюті, ніж показ, — потрібні курси НБУ
  useEffect(() => {
    if (cfg.enabled && cfg.currency !== displayCurrency()) loadRates().catch(() => {})
  }, [cfg.enabled, cfg.currency])
  return cfg
}

/** Розбір тексту з колонки «Оплата» робочої таблиці: «оплачено 19,03,2026», «рахунок від 8-10-2026 оплачено 23.10»,
 *  «счет віставлен / 11-10», «счет октября», TRUE/FALSE. year — рік, якщо в даті його немає. */
export function parsePayText(raw: string | boolean | null | undefined, year: number): Partial<Pick<Launch, 'pay_status' | 'pay_invoice' | 'pay_invoiced_at' | 'pay_paid_at'>> {
  if (raw === true) return { pay_status: 'paid' }
  if (raw === false || raw == null) return {}
  const s = String(raw).trim()
  if (!s) return {}
  const low = s.toLowerCase()
  if (low === 'true') return { pay_status: 'paid' }
  if (low === 'false') return {}
  const dates = [...s.matchAll(/(\d{1,2})[.,\-/](\d{1,2})(?:[.,\-/](\d{2,4}))?/g)].map(m => {
    const d = Number(m[1]); const mo = Number(m[2])
    let y = m[3] ? Number(m[3]) : year
    if (y < 100) y += 2000
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return null
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  })
  const paid = /оплачен|оплочен|paid/.test(low)
  const inv = /сч[её]т|счте|рахун|invoice|ф-?ра|faktur/.test(low)
  if (paid) {
    const out: ReturnType<typeof parsePayText> = { pay_status: 'paid' }
    if (inv) {
      out.pay_invoice = s.replace(/\s*оплач.*$/i, '').trim() || null
      out.pay_invoiced_at = dates[0] ?? null
      out.pay_paid_at = dates[1] ?? null
    } else {
      out.pay_paid_at = dates[0] ?? null
    }
    return out
  }
  if (inv) return { pay_status: 'invoiced', pay_invoice: s, pay_invoiced_at: dates[0] ?? null }
  return {}
}
