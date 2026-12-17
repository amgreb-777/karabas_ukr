// Витрати на роботу сайту → public.site_costs (по місяцях, USD) і стан оновлення → workspace_config.site_costs_status.
// Claude API: токени й вартість усієї організації Anthropic з Usage and Cost Analytics API
//   (секрет ANTHROPIC_ADMIN_KEY — Admin API key «sk-ant-admin…» з Claude Console; без нього пропускається).
// Абонплати (підписка Claude, Supabase, Vercel): суми з workspace_config.site_costs. Поточний місяць оновлюється,
//   минулі не переписуються — так зберігається історія, коли сума абонплати змінюється.
// Тіло: {} — оновити (лише власник); { "cron": true } з x-cron-token — щоденне оновлення з pg_cron.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// subs_from — «YYYY-MM», з якого рахуються абонплати (якщо облік Claude API починається раніше); за замовчуванням = start
type Config = { share: number; claude_sub: number; supabase: number; vercel: number; start: string; subs_from?: string }
const DEFAULT: Config = { share: 0.5, claude_sub: 0, supabase: 25, vercel: 0, start: '2026-12' }
const SUBS = ['claude_sub', 'supabase', 'vercel'] as const

const ANTHROPIC = 'https://api.anthropic.com/v1/organizations/analytics'
// Найраніша дата й глибина, які віддає Usage and Cost Analytics API
const API_FLOOR = Date.parse('2026-01-01T00:00:00Z')
const LOOKBACK_MS = 364 * 86400_000

const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1))
const iso = (d: Date) => d.toISOString().slice(0, 10)

/** Місяці від «YYYY-MM» до поточного (UTC), не більше 24. */
function monthsFrom(start: string): Date[] {
  const m = start.match(/^(\d{4})-(\d{2})$/)
  const now = new Date()
  let d = m ? monthStart(+m[1], +m[2] - 1) : monthStart(now.getUTCFullYear(), now.getUTCMonth())
  const last = monthStart(now.getUTCFullYear(), now.getUTCMonth())
  if (d > last) d = last
  const out: Date[] = []
  while (d <= last && out.length < 24) {
    out.push(d)
    d = monthStart(d.getUTCFullYear(), d.getUTCMonth() + 1)
  }
  return out
}

type UsageRow = {
  usage?: {
    uncached_input_tokens?: number
    cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number }
    cache_read_input_tokens?: number
    output_tokens?: number
    total_tokens?: number
    requests?: number
  }
  cost?: { amount?: string; currency?: string }
}

/** Усі рядки звіту за період (без розбивки й без часових кошиків — підсумок за весь період). */
async function report(key: string, kind: 'usage' | 'cost', from: Date, to: Date): Promise<UsageRow[]> {
  const rows: UsageRow[] = []
  let page: string | null = null
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ starting_at: from.toISOString(), ending_at: to.toISOString(), limit: '1000' })
    if (page) q.set('page', page)
    const res = await fetch(`${ANTHROPIC}/${kind}?${q}`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'analytics-usage-cost-2026-08-24' },
    })
    if (!res.ok) {
      const t = await res.text()
      let msg = t.slice(0, 200)
      try { msg = JSON.parse(t)?.error?.message ?? msg } catch { /* текст як є */ }
      if (res.status === 401 || res.status === 403) throw new Error(`Anthropic не прийняв ключ (${res.status}): потрібен Admin API key «sk-ant-admin…» організації. ${msg}`)
      throw new Error(`Anthropic ${kind}: HTTP ${res.status} ${msg}`)
    }
    const j = await res.json()
    rows.push(...((j?.data ?? []) as UsageRow[]))
    if (!j?.has_more || !j?.next_page) break
    page = j.next_page
  }
  return rows
}

/** Токени й вартість (USD) Claude API за місяць; null — місяць поза межами, які віддає API. */
async function claudeMonth(key: string, m: Date) {
  const next = monthStart(m.getUTCFullYear(), m.getUTCMonth() + 1)
  const now = Date.now()
  const from = new Date(Math.max(m.getTime(), API_FLOOR, now - LOOKBACK_MS))
  // Кінець — до повної години (API округлює вниз), не пізніше кінця місяця
  const to = new Date(Math.min(next.getTime(), Math.floor(now / 3600_000) * 3600_000))
  if (to <= from) return null
  const [usage, cost] = [await report(key, 'usage', from, to), await report(key, 'cost', from, to)]
  const t = { uncached: 0, cache_write: 0, cache_read: 0, output: 0, total: 0, requests: 0 }
  for (const r of usage) {
    const u = r.usage ?? {}
    t.uncached += u.uncached_input_tokens ?? 0
    t.cache_write += (u.cache_creation?.ephemeral_1h_input_tokens ?? 0) + (u.cache_creation?.ephemeral_5m_input_tokens ?? 0)
    t.cache_read += u.cache_read_input_tokens ?? 0
    t.output += u.output_tokens ?? 0
    t.total += u.total_tokens ?? 0
    t.requests += u.requests ?? 0
  }
  // amount — центи десятковим рядком (після знижок, до кредитів)
  const cents = cost.reduce((s, r) => s + (Number(r.cost?.amount) || 0), 0)
  return { tokens: t, usd: Math.round(cents) / 100 }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const cronToken = req.headers.get('x-cron-token')
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ ok: false, error: 'Невірний токен' }, 401)
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    if (!authData?.user) return json({ ok: false, error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role').eq('user_id', authData.user.id).maybeSingle()
    if (m?.role !== 'owner') return json({ ok: false, error: 'Оновлювати витрати може лише власник' }, 403)
  }

  const { data: c } = await admin.from('workspace_config').select('value').eq('key', 'site_costs').maybeSingle()
  const cfg: Config = { ...DEFAULT, ...(c?.value ?? {}) }
  const months = monthsFrom(cfg.start)
  const current = months.at(-1)!
  const syncedAt = new Date().toISOString()

  // Абонплати: минулі місяці — лише якщо запису ще немає, поточний — завжди за актуальною сумою
  const { data: existing, error: exErr } = await admin.from('site_costs').select('month, service').in('service', [...SUBS])
  if (exErr) return json({ ok: false, error: exErr.message }, 500)
  const have = new Set((existing ?? []).map(r => `${r.month}|${r.service}`))
  const subRows: Record<string, unknown>[] = []
  const dropCurrent: string[] = []
  const subsFrom = /^\d{4}-\d{2}$/.test(cfg.subs_from ?? '') ? cfg.subs_from! : cfg.start
  for (const m of months) {
    const isCurrent = m.getTime() === current.getTime()
    if (!isCurrent && iso(m).slice(0, 7) < subsFrom) continue
    for (const s of SUBS) {
      const amount = Math.max(0, Number(cfg[s]) || 0)
      if (!isCurrent && have.has(`${iso(m)}|${s}`)) continue
      if (amount > 0) subRows.push({ month: iso(m), service: s, amount_usd: amount, source: 'plan', synced_at: syncedAt })
      else if (isCurrent) dropCurrent.push(s)
    }
  }
  if (subRows.length) {
    const { error } = await admin.from('site_costs').upsert(subRows, { onConflict: 'month,service' })
    if (error) return json({ ok: false, error: error.message }, 500)
  }
  if (dropCurrent.length) await admin.from('site_costs').delete().eq('month', iso(current)).in('service', dropCurrent)

  // Claude API
  const key = Deno.env.get('ANTHROPIC_ADMIN_KEY')
  let claude: { state: 'ok' | 'no_key' | 'error'; error?: string; months?: number } = { state: 'no_key' }
  if (key) {
    try {
      let n = 0
      for (const m of months) {
        const r = await claudeMonth(key, m)
        if (!r) continue
        const { error } = await admin.from('site_costs').upsert(
          { month: iso(m), service: 'claude_api', amount_usd: r.usd, tokens: r.tokens, source: 'api', synced_at: syncedAt },
          { onConflict: 'month,service' },
        )
        if (error) throw new Error(error.message)
        n++
      }
      claude = { state: 'ok', months: n }
    } catch (e) {
      claude = { state: 'error', error: (e as Error).message }
    }
  }

  const status = { synced_at: syncedAt, claude }
  await admin.from('workspace_config').upsert({ key: 'site_costs_status', value: status, updated_at: syncedAt })
  return json({ ok: true, months: months.length, ...status })
})
