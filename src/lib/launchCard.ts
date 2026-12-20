import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import type { Launch, TicketSnapshot } from '../types'
import { convert, displayCurrency, launchCurrency, useMoneyVersion } from './money'

/** Картка запуску доступна для таблиці 2026 року, якщо старт РК або сама подія — від 01.09.2026
 *  (довгі кампанії, запущені раніше, з подією восени — теж). */
export const CARD_FROM = '2026-09-01'
export const hasCard = (l: Pick<Launch, 'year' | 'start_date' | 'event_date'>) =>
  l.year === 2026 && ((!!l.start_date && l.start_date >= CARD_FROM) || (!!l.event_date && l.event_date >= CARD_FROM))
export const cardHref = (id: number) => `#launch/${id}`

export interface LaunchStats {
  launch_id: number
  adset_id: string | null
  adset_name: string | null
  adset_status: string | null
  adset_start: string | null
  adset_end: string | null
  spend: number | null
  impressions: number | null
  reach: number | null
  link_clicks: number | null
  purchases: number | null
  error: string | null
  synced_at: string
}

/** Налаштування групи оголошень (готові рядки «назва — значення») і сирі дані Meta. */
export interface AdsetDetails {
  id: string
  name: string | null
  status: string | null
  effective_status: string | null
  campaign: { id: string; name: string } | null
  settings: [string, string][]
  raw: unknown
}

export interface AdMedia { url: string; kind: 'image' | 'video' }

/** Одне оголошення групи: статус, крео (тексти, посилання, медіа) і статистика за весь час. */
export interface AdItem {
  id: string
  name: string | null
  status: string | null
  effective_status: string | null
  created_time: string | null
  updated_time: string | null
  issues: string[]
  review: string[]
  preview_link: string | null
  stats: { spend: number; impressions: number; reach: number; frequency: number; link_clicks: number; purchases: number } | null
  creative: {
    id: string | null
    name: string | null
    type: 'image' | 'video' | 'carousel' | 'dynamic' | 'post'
    texts: string[]
    headlines: string[]
    descriptions: string[]
    links: string[]
    url_tags: string | null
    ctas: string[]
    media: AdMedia[]
    post_link: string | null
    instagram_link: string | null
    video_links: string[]
    /** Покращення креативу Meta (creative_features_spec); undefined — дані завантажено до появи цього поля. */
    features?: Record<string, unknown> | null
    formats?: string[] | null
  }
}

export interface LaunchAds {
  launch_id: number
  adset_id: string | null
  adset: AdsetDetails | null
  ads: AdItem[]
  error: string | null
  synced_at: string
}

export interface DailyStat {
  day: string
  spend: number
  impressions: number
  reach: number
  link_clicks: number
  purchases: number
}

const STALE_MS = 3 * 3600_000 // статистику з Meta оновлюємо автоматично, якщо вона старша за 3 год

async function invoke(name: string, body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    let msg = error.message
    try {
      msg = (await (error as { context?: Response }).context?.json())?.error ?? msg
    } catch { /* тіло без JSON */ }
    throw new Error(msg)
  }
  if (data && data.ok === false && data.error) throw new Error(data.error)
  return data
}

/** Дані картки: статистика з Meta (кеш у базі + автооновлення). */
export function useLaunchCard(launch: Launch | undefined) {
  const id = launch?.id
  const [stats, setStats] = useState<LaunchStats | null>(null)
  const [daily, setDaily] = useState<DailyStat[]>([])
  const [loaded, setLoaded] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [statsErr, setStatsErr] = useState<string | null>(null)

  const loadStats = useCallback(async () => {
    if (!id) return null
    const [s, d] = await Promise.all([
      supabase.from('launch_stats').select('*').eq('launch_id', id).maybeSingle(),
      supabase.from('launch_daily_stats').select('day,spend,impressions,reach,link_clicks,purchases').eq('launch_id', id).order('day'),
    ])
    const st = (s.data as LaunchStats | null) ?? null
    setStats(st)
    setDaily(((d.data as DailyStat[] | null) ?? []).map(r => ({ ...r, spend: Number(r.spend) })))
    return st
  }, [id])

  const refreshStats = useCallback(async () => {
    if (!id) return
    setSyncing(true)
    setStatsErr(null)
    try {
      await invoke('launch-stats', { launch_id: id })
    } catch (e) {
      setStatsErr((e as Error).message)
    } finally {
      await loadStats()
      setSyncing(false)
    }
  }, [id, loadStats])

  // Оголошення групи: кеш у launch_ads, оновлення через adset-ads (посилання на картинки Meta живуть обмежений час)
  const [ads, setAds] = useState<LaunchAds | null>(null)
  const [adsSyncing, setAdsSyncing] = useState(false)
  const [adsErr, setAdsErr] = useState<string | null>(null)
  const loadAds = useCallback(async () => {
    if (!id) return null
    const { data } = await supabase.from('launch_ads').select('*').eq('launch_id', id).maybeSingle()
    const row = (data as LaunchAds | null) ?? null
    setAds(row)
    return row
  }, [id])
  const refreshAds = useCallback(async () => {
    if (!id) return
    setAdsSyncing(true)
    setAdsErr(null)
    try {
      await invoke('adset-ads', { launch_id: id })
    } catch (e) {
      setAdsErr((e as Error).message)
    } finally {
      await loadAds()
      setAdsSyncing(false)
    }
  }, [id, loadAds])

  /** Вимкнути (PAUSED) або увімкнути (ACTIVE) групу оголошень у Meta. Повертає новий статус Meta. */
  const setAdsetStatus = useCallback(async (status: 'PAUSED' | 'ACTIVE') => {
    if (!id) return null
    const res = await invoke('adset-status', { launch_id: id, status })
    await loadStats()
    return (res?.adset_status as string | null) ?? null
  }, [id, loadStats])

  /** Вимкнути (PAUSED) або увімкнути (ACTIVE) одне оголошення групи в Meta; кеш оголошень оновлює сервер. */
  const setAdStatus = useCallback(async (adId: string, status: 'PAUSED' | 'ACTIVE') => {
    if (!id) return null
    const res = await invoke('adset-status', { launch_id: id, ad_id: adId, status })
    await loadAds()
    return (res?.effective_status as string | null) ?? null
  }, [id, loadAds])

  // Продаж квитків: знімки по днях (launch_ticket_snapshots) + оновлення однієї події зі звіту продажів
  const [snapshots, setSnapshots] = useState<TicketSnapshot[]>([])
  const [salesSyncing, setSalesSyncing] = useState(false)
  const [salesErr, setSalesErr] = useState<string | null>(null)
  const loadSnapshots = useCallback(async () => {
    if (!id) return
    const { data } = await supabase.from('launch_ticket_snapshots').select('day,tickets_sold,sold,reserved,sum,source,taken_at').eq('launch_id', id).order('day')
    setSnapshots(((data as TicketSnapshot[] | null) ?? []).map(r => ({ ...r, sum: Number(r.sum) })))
  }, [id])
  /** Повертає звіт sync-sales: launch — знайдений рядок або null, якщо події немає у звіті. */
  const refreshSales = useCallback(async () => {
    if (!id) return null
    setSalesSyncing(true)
    setSalesErr(null)
    try {
      return await invoke('sync-sales', { launch_id: id }) as { launch: { qty: number; from: number | null } | null }
    } catch (e) {
      setSalesErr((e as Error).message)
      return null
    } finally {
      await loadSnapshots()
      setSalesSyncing(false)
    }
  }, [id, loadSnapshots])

  useEffect(() => {
    if (!id) return
    let alive = true
    setLoaded(false)
    setStats(null); setDaily([]); setStatsErr(null); setAds(null); setAdsErr(null); setSnapshots([]); setSalesErr(null)
    loadSnapshots()
    loadStats().then(st => {
      if (!alive) return
      setLoaded(true)
      const stale = !st || Date.now() - new Date(st.synced_at).getTime() > STALE_MS
      if (stale && launch?.adset_id) refreshStats()
    })
    loadAds().then(a => {
      if (!alive) return
      const stale = !a || Date.now() - new Date(a.synced_at).getTime() > STALE_MS
      if (stale && launch?.adset_id) refreshAds()
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Витрати з Meta приходять у валюті кабінету — показуємо у вибраній валюті за курсом НБУ на день
  const money = useMoneyVersion()
  const cur = launch ? launchCurrency(launch) : null
  const shown = useMemo(() => {
    void money
    const disp = displayCurrency()
    if (!cur || cur === disp) return { stats, daily, ads }
    const lastDay = daily.length ? daily[daily.length - 1].day : launch?.last_impression_date ?? null
    const c = (v: number, day: string | null) => convert(v, cur, day, disp)
    return {
      stats: stats && { ...stats, spend: stats.spend == null ? null : c(Number(stats.spend), lastDay) },
      daily: daily.map(d => ({ ...d, spend: c(d.spend, d.day) })),
      ads: ads && { ...ads, ads: ads.ads.map(a => (a.stats ? { ...a, stats: { ...a.stats, spend: c(Number(a.stats.spend), lastDay) } } : a)) },
    }
  }, [stats, daily, ads, cur, money, launch?.last_impression_date])

  return { stats: shown.stats, daily: shown.daily, loaded, syncing, statsErr, refreshStats, setAdsetStatus, setAdStatus, ads: shown.ads, adsSyncing, adsErr, refreshAds, snapshots, salesSyncing, salesErr, refreshSales }
}

/** Рядки без показів на краях (Meta інколи повертає нулі після зупинки) відкидаємо. */
export function activeDays(rows: DailyStat[]): DailyStat[] {
  const first = rows.findIndex(r => r.impressions > 0 || r.spend > 0)
  if (first < 0) return []
  let last = rows.length - 1
  while (last > first && !(rows[last].impressions > 0 || rows[last].spend > 0)) last--
  return rows.slice(first, last + 1)
}

/** Дні між першим і останнім днем з показами, без пропусків (дні без показів — нулі). */
export function fillDays(all: DailyStat[]): DailyStat[] {
  const rows = activeDays(all)
  if (!rows.length) return []
  const byDay = new Map(rows.map(r => [r.day, r]))
  const out: DailyStat[] = []
  const end = new Date(rows[rows.length - 1].day + 'T00:00:00Z')
  for (let d = new Date(rows[0].day + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10)
    out.push(byDay.get(key) ?? { day: key, spend: 0, impressions: 0, reach: 0, link_clicks: 0, purchases: 0 })
  }
  return out
}

/** Рядок графіка й таблиці по днях: витрати з Meta + продажі квитків зі знімків. */
export interface DayRow extends DailyStat {
  /** «Разом, шт» на цей день (знімок), null — знімка немає */
  tickets: number | null
  /** Продано за день = знімок − попередній знімок; null — немає з чим порівняти */
  ticketsDelta: number | null
  /** Скільки днів охоплює приріст (якщо між знімками були пропуски) */
  deltaDays: number
}

const EMPTY_DAY = (day: string): DailyStat => ({ day, spend: 0, impressions: 0, reach: 0, link_clicks: 0, purchases: 0 })

/** Спільна шкала днів: від першого до останнього дня з показами або знімком продажів, без пропусків. */
export function mergeDays(spend: DailyStat[], snaps: TicketSnapshot[]): DayRow[] {
  const keys = [...spend.map(d => d.day), ...snaps.map(s => s.day)].sort()
  if (!keys.length) return []
  const bySpend = new Map(spend.map(d => [d.day, d]))
  const bySnap = new Map(snaps.map(s => [s.day, s]))
  const out: DayRow[] = []
  let prev: { day: string; qty: number } | null = null
  const end = new Date(keys[keys.length - 1] + 'T00:00:00Z')
  for (let d = new Date(keys[0] + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10)
    const s = bySnap.get(day)
    const gap: number = prev ? Math.round((Date.parse(day) - Date.parse(prev.day)) / 86400_000) : 0
    out.push({
      ...(bySpend.get(day) ?? EMPTY_DAY(day)),
      // Лише фактично продані (без «у реалізації»)
      tickets: s ? s.sold : null,
      ticketsDelta: s && prev ? s.sold - prev.qty : null,
      deltaDays: s && prev ? gap : 0,
    })
    if (s) prev = { day, qty: s.sold }
  }
  return out
}
