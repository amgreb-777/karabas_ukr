import { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { accountFor, adAccountsNow, onAdAccounts, reloadAdAccounts } from './accounts'
import type { Launch } from '../types'

/** Валюта показу сум: вибрана в шапці (зберігається в браузері) або основна валюта простору.
 *  Суми в базі лишаються у валюті свого кабінету Meta; перерахунок — за офіційним курсом НБУ на дату. */

const KEY = 'money.currency'
const SYMBOL: Record<string, string> = { USD: '$', EUR: '€', UAH: '₴', PLN: 'zł', GBP: '£', CZK: 'Kč', CHF: 'CHF' }
export const CURRENCY_NAME: Record<string, string> = {
  USD: 'долар США', EUR: 'євро', UAH: 'гривня', PLN: 'польський злотий', GBP: 'фунт стерлінгів', CZK: 'чеська крона', CHF: 'швейцарський франк',
}
/** Валюти, на які завжди можна перемкнутися (крім валют кабінетів). */
const EXTRA = ['EUR', 'UAH']

type Series = { days: string[]; uah: number[] }
let rates: Map<string, Series> | null = null
let ratesPending: Promise<void> | null = null
let chosen: string | null = (() => {
  try { return localStorage.getItem(KEY) } catch { return null }
})()
let version = 0
const listeners = new Set<(v: number) => void>()
const bump = () => { version++; markCurrency(); listeners.forEach(f => f(version)) }
/** Тон сторінки за валютою показу — html[data-currency] (кольори в styles.css). */
function markCurrency() {
  // Поки кабінети не завантажені, валюта ще невідома — лишаємо нейтральний тон
  if (!adAccountsNow()) return
  try { document.documentElement.dataset.currency = displayCurrency() } catch { /* немає DOM */ }
}
// Валюта запусків залежить від кабінетів — після їх (пере)завантаження все перераховуємо
onAdAccounts(() => {
  bump()
  if (needsRates()) loadRates().catch(() => {})
})

export const currencySymbol = (code: string) => SYMBOL[code] ?? code

/** Основна валюта простору — валюта першого активного кабінету з «Налаштувань» (або USD). */
export function baseCurrency(): string {
  const list = adAccountsNow() ?? []
  return (list.find(a => a.active) ?? list[0])?.currency ?? 'USD'
}

/** Валюти перемикача: валюти кабінетів у їхньому порядку, далі EUR і UAH. */
export function currencyOptions(): string[] {
  const list = (adAccountsNow() ?? []).filter(a => a.active)
  return [...new Set([baseCurrency(), ...list.map(a => a.currency), ...EXTRA])]
}

/** Валюта, в якій зараз показуються суми. */
export function displayCurrency(): string {
  return chosen && currencyOptions().includes(chosen) ? chosen : baseCurrency()
}

export function setDisplayCurrency(code: string) {
  chosen = code
  try { localStorage.setItem(KEY, code) } catch { /* приватний режим */ }
  bump()
  if (code !== baseCurrency() || needsRates()) loadRates().catch(() => {})
}

/** Чи перераховуються суми: хоч один активний кабінет веде витрати не у валюті показу. */
export function isConverted(): boolean {
  const cur = displayCurrency()
  return (adAccountsNow() ?? []).some(a => a.active && a.currency !== cur)
}

/** Чи потрібні курси: показ не в основній валюті або кабінети в різних валютах. */
function needsRates() {
  const cur = displayCurrency()
  return (adAccountsNow() ?? []).some(a => a.currency !== cur)
}

/** Чи курси НБУ вже завантажені. */
export const ratesLoaded = () => !!rates

/** Курси НБУ з бази (усі дні) — завантажуються один раз за сеанс. */
export function loadRates(): Promise<void> {
  if (rates) return Promise.resolve()
  if (ratesPending) return ratesPending
  ratesPending = (async () => {
    const map = new Map<string, Series>()
    const PAGE = 1000
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from('fx_rates').select('code, day, uah').order('code').order('day').range(from, from + PAGE - 1)
      if (error) throw new Error(error.message)
      for (const r of data ?? []) {
        let s = map.get(r.code)
        if (!s) map.set(r.code, (s = { days: [], uah: [] }))
        s.days.push(r.day)
        s.uah.push(Number(r.uah))
      }
      if (!data || data.length < PAGE) break
    }
    rates = map
    bump()
    // Якщо курсів за останні дні ще немає — просимо сервер дозавантажити (раз на сеанс)
    const today = new Date().toISOString().slice(0, 10)
    const stale = [...map.values()].some(s => s.days[s.days.length - 1] < today) || map.size === 0
    if (stale) {
      supabase.functions.invoke('fx-rates', { body: {} }).then(({ data }) => {
        if (data?.saved && Object.values(data.saved as Record<string, number>).some(Boolean)) { rates = null; loadRates().catch(() => {}) }
      })
    }
  })().finally(() => { ratesPending = null })
  return ratesPending
}

/** Гривень за 1 одиницю валюти на дату (курс НБУ, що діяв того дня); null — курсу немає. */
export function uahRate(code: string, day?: string | null): number | null {
  if (code === 'UAH') return 1
  const s = rates?.get(code)
  if (!s || !s.days.length) return null
  const d = day ?? s.days[s.days.length - 1]
  // Останній курс на дату d або раніше (вихідні, свята — діє попередній)
  let lo = 0, hi = s.days.length - 1, at = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (s.days[mid] <= d) { at = mid; lo = mid + 1 } else hi = mid - 1
  }
  return s.uah[at < 0 ? 0 : at]
}

/** Перерахувати суму з валюти from у валюту показу (або в to) за курсом НБУ на дату. NaN — курсу ще немає. */
export function convert(amount: number, from: string, day?: string | null, to = displayCurrency()): number {
  if (from === to || !amount) return amount
  const a = uahRate(from, day)
  const b = uahRate(to, day)
  return a && b ? (amount * a) / b : NaN
}

/** Номінальна валюта запуску — валюта його кабінету Meta. */
export function launchCurrency(l: Pick<Launch, 'adset_id' | 'ad_account_id'>): string {
  const acc = l.adset_id ? accountFor(l.adset_id.trim(), l.ad_account_id) : l.ad_account_id ? accountFor('', l.ad_account_id) : null
  return acc?.currency ?? baseCurrency()
}

/** Дата курсу для підсумкових сум запуску: останній день показів, інакше старт. */
const launchDay = (l: Pick<Launch, 'last_impression_date' | 'start_date'>) => l.last_impression_date ?? l.start_date
const MONEY_FIELDS = ['spent_usd', 'daily_budget', 'total_budget'] as const

/** Запуск із сумами у валюті показу: витрати — за курсом на останній день показів, бюджети — на день старту.
 *  Справжні значення (у валюті кабінету) лишаються в native — їх і редагуємо. Якщо валюти збігаються — той самий об'єкт. */
export function toDisplay(l: Launch, disp = displayCurrency()): Launch {
  const cur = launchCurrency(l)
  if (cur === disp) return l
  const conv = (v: number | null, day: string | null) => (v == null ? null : convert(Number(v), cur, day, disp))
  return {
    ...l,
    spent_usd: conv(l.spent_usd, launchDay(l)),
    daily_budget: conv(l.daily_budget, l.start_date ?? launchDay(l)),
    total_budget: conv(l.total_budget, l.start_date ?? launchDay(l)),
    native: { currency: cur, spent_usd: l.spent_usd, daily_budget: l.daily_budget, total_budget: l.total_budget },
  }
}

/** Запуск зі справжніми сумами у валюті кабінету (для редагування й копіювання). */
export function nativeLaunch<T extends Partial<Launch>>(l: T): T {
  const n = l.native
  if (!n) return l
  const out = { ...l } as T & { native?: unknown }
  for (const k of MONEY_FIELDS) (out as Record<string, unknown>)[k] = n[k]
  delete out.native
  return out
}

/** Версія налаштувань валюти: змінюється при перемиканні валюти й завантаженні курсів —
 *  додавайте її в залежності useMemo, де рахуються суми. */
export function useMoneyVersion(): number {
  const [v, setV] = useState(version)
  useEffect(() => {
    listeners.add(setV)
    setV(version)
    return () => { listeners.delete(setV) }
  }, [])
  return v
}

/** Стан перемикача валюти для шапки. Підвантажує кабінети й курси, коли вони потрібні. */
export function useCurrency() {
  const v = useMoneyVersion()
  useEffect(() => {
    let alive = true
    const go = () => { if (alive && needsRates()) loadRates().catch(() => {}) }
    if (adAccountsNow()) go()
    else reloadAdAccounts().then(() => { if (alive) { bump(); go() } }).catch(() => {})
    return () => { alive = false }
  }, [v])
  const code = displayCurrency()
  const latest = code === 'UAH' ? null : uahRate(code)
  return { code, options: currencyOptions(), set: setDisplayCurrency, version: v, ratesReady: !!rates, latestUah: latest }
}

// ── Форматування ────────────────────────────────────────────────────────────

const nf2 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 })
const nfCents = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Число з символом валюти: «$518,4» для долара, «518,4 zł» для інших. */
export function withSymbol(text: string, code = displayCurrency()): string {
  const s = currencySymbol(code)
  return code === 'USD' ? s + text : text + '\u00a0' + s // нерозривний пробіл: символ не переноситься
}

/** Сума у валюті показу (вже перерахована). NaN — курс ще завантажується. */
export function fmtMoney(n: number | null | undefined, code = displayCurrency()): string {
  if (n === null || n === undefined) return '—'
  if (Number.isNaN(n)) return '…'
  return withSymbol(nf2.format(n), code)
}

/** Сума завжди з центами: $518,40 (звіти про зміни, де важлива точність). */
export function fmtMoneyCents(n: number | null | undefined, code = displayCurrency()): string {
  if (n === null || n === undefined) return '—'
  if (Number.isNaN(n)) return '…'
  return withSymbol(nfCents.format(n), code)
}

/** Формат числа з валютою для Excel (exceljs numFmt), напр. «"$"#,##0.00» або «#,##0.00 "zł"». */
export function xlMoneyFmt(pattern = '#,##0.00', code = displayCurrency()): string {
  const s = currencySymbol(code).replace(/"/g, '')
  return code === 'USD' ? `"${s}"${pattern}` : `${pattern} "${s}"`
}

/** Підпис валюти в заголовках: «$», «zł», «€», «₴». */
export const curLabel = (code = displayCurrency()) => currencySymbol(code)
