import { useEffect, useState } from 'react'
import { supabase } from '../supabase'

/** Доступ поточного учасника: власник може обмежити його роками запуску та/або номерами запусків.
 *  Самі дані відсікають правила доступу бази; тут — лише щоб сайт не показував загальних кнопок і сум,
 *  яких обмеженому учаснику не видно. */
export interface MyAccess {
  loaded: boolean
  limited: boolean
  years: number[]
  launches: string[]
}

const NONE: MyAccess = { loaded: false, limited: false, years: [], launches: [] }
let cache: { uid: string; v: MyAccess } | null = null
let pending: Promise<MyAccess> | null = null
const listeners = new Set<(v: MyAccess) => void>()

async function load(): Promise<MyAccess> {
  const { data: s } = await supabase.auth.getSession()
  const uid = s.session?.user.id
  if (!uid) return NONE
  if (cache?.uid === uid) return cache.v
  pending ??= (async () => {
    const { data } = await supabase.from('workspace_members').select('role, access_years, access_launches').eq('user_id', uid).maybeSingle()
    const years = ((data?.access_years ?? []) as number[]).map(Number)
    const launches = (data?.access_launches ?? []) as string[]
    const v: MyAccess = { loaded: true, limited: !!data && data.role !== 'owner' && (years.length > 0 || launches.length > 0), years, launches }
    cache = { uid, v }
    listeners.forEach(f => f(v))
    return v
  })().finally(() => { pending = null })
  return pending
}

export function useMyAccess(): MyAccess {
  const [v, setV] = useState<MyAccess>(cache?.v ?? NONE)
  useEffect(() => {
    listeners.add(setV)
    void load().then(setV)
    return () => { listeners.delete(setV) }
  }, [])
  return v
}

/** Номер запуску, як у колонці «№»: «12», «Т7». Латинську T, «№» і «#» приводимо до вигляду сайту. */
export function normLaunchNo(raw: string): string | null {
  const s = raw.trim().replace(/^[№#]\s*/, '').toUpperCase().replace(/^T/, 'Т').replace(/\s+/g, '')
  return /^Т?\d+$/.test(s) ? s.replace(/^(Т?)0+(\d)/, '$1$2') : null
}

/** Перелік номерів через кому (або пробіл / крапку з комою) → унікальні номери по порядку і нерозпізнані шматки. */
export function parseLaunchList(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = []
  const bad: string[] = []
  for (const part of text.split(/[,;\s]+/)) {
    if (!part.trim()) continue
    const n = normLaunchNo(part)
    if (n) { if (!ok.includes(n)) ok.push(n) } else bad.push(part.trim())
  }
  const key = (s: string) => (s.startsWith('Т') ? 1e9 : 0) + Number(s.replace('Т', ''))
  ok.sort((a, b) => key(a) - key(b))
  return { ok, bad }
}

/** Короткий опис доступу: «усі запуски» або «2025 · №12, 45, Т7». */
export function accessSummary(years: number[] | null | undefined, launches: string[] | null | undefined): string {
  const y = [...(years ?? [])].sort((a, b) => a - b)
  const l = launches ?? []
  if (!y.length && !l.length) return 'усі запуски'
  return [y.length ? `${y.length > 1 ? 'роки' : 'рік'} ${y.join(', ')}` : null, l.length ? `№ ${l.join(', ')}` : null].filter(Boolean).join(' · ')
}
