import { useEffect, useState } from 'react'
import { supabase } from '../supabase'

/** Формат робочої таблиці — як її читає функція sync-sheets. */
export type SheetFormat = 'ua_main' | 'ua_teatr' | 'eu_region'

export interface WorkSheet {
  /** Мітка рядків у базі (launches.source); після додавання не змінюється */
  source: string
  label: string
  id: string
  gid: string
  format: SheetFormat
  active: boolean
}

export const SHEET_FORMATS: Record<SheetFormat, { label: string; hint: string }> = {
  ua_main: { label: 'Карабас target UKR', hint: 'Українська основна таблиця: № у колонці A, ID групи Meta в колонці L.' },
  ua_teatr: { label: 'запуски teatr.org', hint: 'Таблиця teatr.org: власна нумерація, ID групи в колонці L, витрати в P–Q.' },
  eu_region: { label: 'Запуски Карабас REGION', hint: 'Європейська: назва групи Meta в колонці K («Місто / дата / подія / час»), ставка в P, оплата в Q.' },
}

/** Українські таблиці — коли список у налаштуваннях ще не збережено (так само вважає функція sync-sheets). */
export const DEFAULT_SHEETS: WorkSheet[] = [
  { source: 'sheet_2026', label: 'Карабас target UKR', id: '1yDGi700W4LJoU-e_b11-I5Yc9B2A1HrPI4VVCdz6gdQ', gid: '1629498957', format: 'ua_main', active: true },
  { source: 'sheet_teatr', label: 'запуски teatr.org', id: '1QE9nhxw9qzhxIL-qoq6gaGj21SOEyGgLr1ZVGMqQHCU', gid: '0', format: 'ua_teatr', active: true },
]

/** Короткі назви старих джерел, яких немає у списку таблиць. */
const LEGACY: Record<string, string> = {
  sheet_2026: 'основна', sheet_2025: 'таблиця 2025', sheet_2024: 'таблиця 2024', sheet_teatr: 'teatr.org', app: 'застосунок',
}

export const sheetUrl = (s: Pick<WorkSheet, 'id' | 'gid'>) => `https://docs.google.com/spreadsheets/d/${s.id}/edit#gid=${s.gid}`

/** Посилання на Google-таблицю → ID і аркуш (gid); без gid — перший аркуш. */
export function parseSheetUrl(raw: string): { id: string; gid: string } | null {
  const s = raw.trim()
  const m = s.match(/\/spreadsheets\/d\/([\w-]{20,80})/) ?? s.match(/^([\w-]{30,80})$/)
  if (!m) return null
  const g = s.match(/[#&?]gid=(\d{1,12})/)
  return { id: m[1], gid: g ? g[1] : '0' }
}

function normalize(v: unknown): WorkSheet[] {
  const list = (v as { sheets?: unknown[] } | null)?.sheets
  if (!Array.isArray(list)) return DEFAULT_SHEETS
  return list.flatMap(x => {
    const o = (x ?? {}) as Record<string, unknown>
    const format = String(o.format ?? '') as SheetFormat
    const id = String(o.id ?? ''), source = String(o.source ?? '')
    if (!SHEET_FORMATS[format] || !id || !source) return []
    return [{ source, id, format, gid: String(o.gid ?? '0'), label: String(o.label ?? '') || source, active: o.active !== false }]
  })
}

let cache: WorkSheet[] | null = null
let pending: Promise<WorkSheet[]> | null = null
const listeners = new Set<(s: WorkSheet[]) => void>()

export function reloadSheets(): Promise<WorkSheet[]> {
  pending = (async () => {
    const { data, error } = await supabase.from('workspace_config').select('value').eq('key', 'sheets').maybeSingle()
    cache = error ? DEFAULT_SHEETS : normalize(data?.value ?? null)
    listeners.forEach(f => f(cache!))
    return cache
  })().finally(() => { pending = null })
  return pending
}

export async function saveSheets(sheets: WorkSheet[]): Promise<void> {
  const value = { sheets: sheets.map(({ source, label, id, gid, format, active }) => ({ source, label, id, gid, format, active })) }
  const { error } = await supabase.from('workspace_config').upsert({ key: 'sheets', value, updated_at: new Date().toISOString() })
  if (error) throw new Error(error.message)
  cache = normalize(value)
  listeners.forEach(f => f(cache!))
}

export function useSheets(): WorkSheet[] {
  const [s, setS] = useState<WorkSheet[]>(cache ?? DEFAULT_SHEETS)
  useEffect(() => {
    listeners.add(setS)
    if (!cache && !pending) reloadSheets().catch(() => {})
    else if (cache) setS(cache)
    return () => { listeners.delete(setS) }
  }, [])
  return s
}

/** Назва таблиці-джерела запуску: зі списку таблиць простору, для старих джерел — коротка. */
export function sourceLabel(source: string | null | undefined, short = true): string {
  if (!source) return ''
  if (short && LEGACY[source]) return LEGACY[source]
  return (cache ?? DEFAULT_SHEETS).find(s => s.source === source)?.label ?? LEGACY[source] ?? source
}

/** Група для фільтра «Таблиця»: річні таблиці UA (sheet_2024…) — одна «основна», teatr.org — «teatr», решта — за міткою джерела. */
export const sourceGroup = (source: string | null | undefined): string =>
  !source ? '' : /^sheet_20\d\d$/.test(source) ? 'main' : source === 'sheet_teatr' ? 'teatr' : source

export const groupLabel = (g: string): string =>
  g === 'main' ? 'Основна таблиця' : g === 'teatr' ? 'teatr.org (додаткова)' : g === 'app' ? 'Додані в застосунку' : sourceLabel(g, false)

/** Групи джерел, що є в даних, з кількістю записів — найбільші спершу. */
export function sourceGroups(rows: { source: string | null }[]): [string, number][] {
  const m = new Map<string, number>()
  for (const r of rows) {
    const g = sourceGroup(r.source)
    if (g) m.set(g, (m.get(g) ?? 0) + 1)
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

/** Мітка для нової таблиці: eu_region / sheet_3 … — не збігається з наявними. */
export function newSource(format: SheetFormat, taken: string[]): string {
  const base = format === 'eu_region' ? 'eu_region' : format === 'ua_teatr' ? 'sheet_teatr' : 'sheet_main'
  if (!taken.includes(base)) return base
  for (let i = 2; ; i++) if (!taken.includes(`${base}_${i}`)) return `${base}_${i}`
}

/** Рік запуску — за датою старту РК; поки старту немає, рік рядка (таблиці або задачі). */
export const launchYear = (r: { start_date?: string | null; year: number }): number =>
  r.start_date && /^\d{4}-/.test(r.start_date) ? Number(r.start_date.slice(0, 4)) : r.year
