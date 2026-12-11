import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { accountFor } from './accounts'
import { convert, displayCurrency, loadRates, useMoneyVersion } from './money'

export type AdsetSpend = {
  day: string
  adset_id: string
  account_id: string
  adset_name: string | null
  campaign_name: string | null
  spend: number
  /** Те саме в гривні за курсом НБУ на день витрат. */
  spend_uah?: number
}

type State = { month: string | null; rows: AdsetSpend[] | null; since: string | null; until: string | null; loading: boolean; error: string | null }

/** Витрати по групах оголошень по днях за календарні тижні (пн–нд), що перетинають місяць «YYYY-MM». */
export function useAdsetSpend(month: string | null) {
  const [state, setState] = useState<State>({ month, rows: null, since: null, until: null, loading: !!month, error: null })

  // Гривневі суми (spend_uah) потрібні завжди, навіть коли всі кабінети й показ в одній валюті
  useEffect(() => { if (month) loadRates().catch(() => {}) }, [month])

  useEffect(() => {
    let alive = true
    setState({ month, rows: null, since: null, until: null, loading: !!month, error: null })
    if (!month) return
    ;(async () => {
      const { data, error } = await supabase.functions.invoke('adset-spend', { body: { month } })
      if (!alive) return
      if (error || data?.ok === false) {
        setState(s => ({ ...s, loading: false, error: data?.error ?? error?.message ?? 'Не вдалося отримати дані з Meta' }))
        return
      }
      const rows = ((data?.rows ?? []) as AdsetSpend[]).map(r => ({ ...r, spend: Number(r.spend) }))
      setState({ month, rows, since: data?.since ?? null, until: data?.until ?? null, loading: false, error: null })
    })()
    return () => { alive = false }
  }, [month])

  const cur = state.month === month ? state : { month, rows: null, since: null, until: null, loading: !!month, error: null }
  // Витрати — у валюті показу за курсом НБУ на день витрат
  const money = useMoneyVersion()
  const rows = useMemo(() => {
    void money
    if (!cur.rows) return null
    const disp = displayCurrency()
    return cur.rows.map(r => {
      const c = accountFor('', r.account_id)?.currency ?? disp
      return { ...r, spend: convert(r.spend, c, r.day, disp), spend_uah: convert(r.spend, c, r.day, 'UAH') }
    })
  }, [cur.rows, money])
  return { ...cur, rows }
}
