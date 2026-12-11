import { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import type { Launch } from '../types'
import type { LaunchStats } from './launchCard'
import { fmtDateTime } from './format'
import { sourceLabel } from './sheets'

/** Час останніх успішних автоматичних/ручних імпортів (з журналу дій, доступний усім учасникам). */
export interface SyncFreshness { sheets: string | null; sales: string | null; spend: string | null; stats: string | null }

let cache: { at: number; data: SyncFreshness } | null = null
export function useSyncFreshness(): SyncFreshness | null {
  const [data, setData] = useState<SyncFreshness | null>(cache?.data ?? null)
  useEffect(() => {
    if (cache && Date.now() - cache.at < 60_000) return
    let alive = true
    supabase.rpc('sync_freshness').then(({ data: d }) => {
      if (!alive || !d) return
      cache = { at: Date.now(), data: d as SyncFreshness }
      setData(d as SyncFreshness)
    })
    return () => { alive = false }
  }, [])
  return data
}

/**
 * Стан даних одного джерела:
 *  - none     — джерела для запуску немає (наприклад, нема ID групи);
 *  - loading  — саме завантажується;
 *  - missing  — ще не завантажено (нуль тут НЕ означає нуль);
 *  - partial  — дані є, але неповні або старші за інші джерела;
 *  - ok       — повні дані; нуль тут — справжній нуль.
 */
export type DataState = 'none' | 'loading' | 'missing' | 'partial' | 'ok'
export interface SourceInfo { state: DataState; text: string; detail?: string }

const DAY = 86_400_000
/** Статуси, за яких група ще показується — дані старші доби вже неповні. */
const RUNNING = new Set(['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'WITH_ISSUES'])

/** Meta (статистика групи оголошень): кліки, покупки, покази. */
export function metaSource(l: Launch, s: LaunchStats | null, syncing: boolean, err: string | null): SourceInfo & { newerSpend: boolean } {
  const base = { newerSpend: false }
  if (!l.adset_id) return { ...base, state: 'none', text: 'немає ID групи оголошень', detail: 'Вкажіть ID групи в запуску, щоб підтягнути статистику з Meta.' }
  if (!s) {
    if (syncing) return { ...base, state: 'loading', text: 'завантажую…' }
    return { ...base, state: 'missing', text: 'ще не завантажено', detail: err ? `Помилка Meta: ${err}` : 'Кліки, покупки й покази ще не підтягувались — натисніть «Оновити з Meta».' }
  }
  const at = fmtDateTime(s.synced_at)
  if (s.error) return { ...base, state: 'partial', text: `на ${at}`, detail: `Meta повернула помилку: ${s.error}` }
  if (s.link_clicks == null || s.purchases == null || s.impressions == null) {
    return { ...base, state: 'partial', text: `на ${at}`, detail: 'Meta не повернула частину показників (кліки, покупки чи покази).' }
  }
  const newerSpend = !!l.spent_synced_at && l.spent_synced_at > s.synced_at && l.spent_usd != null && Math.abs(l.spent_usd - (s.spend ?? 0)) > Math.max(0.5, Math.abs(s.spend ?? 0) * 0.005) // допуск на різницю курсів при перерахунку валюти
  if (newerSpend) {
    return { state: 'partial', newerSpend, text: `на ${at}`,
      detail: `Кліки, покупки й покази — на ${at}, а витрати вже оновились на ${fmtDateTime(l.spent_synced_at!)}. Натисніть «Оновити з Meta», щоб вирівняти.` }
  }
  const age = Date.now() - new Date(s.synced_at).getTime()
  if (age > 1.1 * DAY && RUNNING.has(s.adset_status ?? '')) {
    return { ...base, state: 'partial', text: `застаріли, на ${at}`, detail: 'Група ще показується, а статистика старша за добу.' }
  }
  return { ...base, state: 'ok', text: `на ${at}` }
}

/** Звіти продажів Karabas: квитки. */
export function salesSource(l: Launch, fr: SyncFreshness | null, syncing: boolean): SourceInfo {
  if (syncing) return { state: 'loading', text: 'оновлюю…' }
  if (l.tickets_sold == null) {
    if (fr?.sales) return { state: 'none', text: `немає у звіті · перевірено ${fmtDateTime(fr.sales)}`, detail: 'Подію не знайдено у звітах продажів Karabas — це не нуль продажів, а відсутність даних.' }
    return { state: 'missing', text: 'ще не завантажено' }
  }
  const at = l.tickets_synced_at ? fmtDateTime(l.tickets_synced_at) : null
  // Останній звіт цієї події вже не містив — показуємо попередні цифри
  if (l.tickets_synced_at && fr?.sales && Date.parse(fr.sales) - Date.parse(l.tickets_synced_at) > 3_600_000) {
    return { state: 'partial', text: `не оновлено, на ${at}`, detail: `Останнє оновлення продажів (${fmtDateTime(fr.sales)}) цю подію не знайшло — показано дані на ${at}.` }
  }
  return { state: 'ok', text: at ? `звіт на ${at}` : 'є у звіті' }
}

const SHEET_LABEL: Record<string, string> = {
  sheet_2026: 'Карабас target UKR', sheet_2025: 'таблиця 2025', sheet_2024: 'таблиця 2024', sheet_teatr: 'запуски teatr.org',
}
/** Google Sheets: назва, дати, бюджет, тип РК. */
export function sheetsSource(l: Launch, fr: SyncFreshness | null): SourceInfo {
  const sheet = SHEET_LABEL[l.source] ?? sourceLabel(l.source, false)
  const where = `${sheet}, рядок ${l.row_no}`
  if (!fr?.sheets) return { state: 'ok', text: where }
  const age = Date.now() - Date.parse(fr.sheets)
  return {
    state: age > 1.1 * DAY ? 'partial' : 'ok',
    text: `${where} · імпорт ${fmtDateTime(fr.sheets)}`,
    detail: age > 1.1 * DAY ? 'Імпорт з Google Sheets не запускався понад добу — нові правки в таблиці могли ще не потрапити.' : undefined,
  }
}

/** Значення показника Meta з урахуванням стану: «ще не завантажено» / «неповні» / справжній нуль. */
export function metricText(n: number | null | undefined, st: DataState, fmt: (n: number) => string): { value: string; muted: boolean } {
  if (n == null) {
    if (st === 'loading') return { value: '…', muted: true }
    if (st === 'none') return { value: 'немає', muted: true }
    return { value: st === 'missing' ? 'не завантажено' : 'неповні', muted: true }
  }
  return { value: fmt(n), muted: false }
}
