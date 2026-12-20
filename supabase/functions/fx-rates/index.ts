// Офіційні курси НБУ → таблиця fx_rates (гривень за 1 одиницю валюти на дату).
// Валюти: USD, EUR, PLN, CHF, GBP, CZK, DKK і валюти всіх кабінетів із «Налаштувань» (крім UAH).
// Тіло: {} — останні 14 днів (будь-який учасник простору);
//       { "from": "2023-01-01", "to"?: "YYYY-MM-DD" } — дозавантажити історію (лише власник);
//       { "cron": true } з x-cron-token — щоденне оновлення з pg_cron.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// CHF, GBP, CZK, DKK — валюти європейських звітів продажів
const BASE_CODES = ['USD', 'EUR', 'PLN', 'CHF', 'GBP', 'CZK', 'DKK']
const ISO = /^\d{4}-\d{2}-\d{2}$/

const kyivDay = (days = 0) => new Date(Date.now() + days * 86400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })
const ymd = (iso: string) => iso.replaceAll('-', '')
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10)

type NbuRow = { exchangedate?: string; cc?: string; rate?: number; units?: number; rate_per_unit?: number }

/** Курси однієї валюти за період (НБУ віддає до року за запит). */
async function fetchRange(code: string, from: string, to: string): Promise<{ code: string; day: string; uah: number }[]> {
  const url = `https://bank.gov.ua/NBU_Exchange/exchange_site?start=${ymd(from)}&end=${ymd(to)}&valcode=${code.toLowerCase()}&sort=exchangedate&order=asc&json`
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`НБУ ${code}: HTTP ${res.status}`)
  const rows = (await res.json()) as NbuRow[]
  const out: { code: string; day: string; uah: number }[] = []
  for (const r of Array.isArray(rows) ? rows : []) {
    const m = (r.exchangedate ?? '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/)
    const per = Number(r.rate_per_unit ?? (r.rate && r.units ? r.rate / r.units : NaN))
    if (m && per > 0) out.push({ code, day: `${m[3]}-${m[2]}-${m[1]}`, uah: per })
  }
  return out
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const body = await req.json().catch(() => ({}))

  let role: string | null = null
  const cronToken = req.headers.get('x-cron-token')
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ ok: false, error: 'Невірний токен' }, 401)
    role = 'cron'
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    if (!authData?.user) return json({ ok: false, error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role').eq('user_id', authData.user.id).maybeSingle()
    role = m?.role ?? null
    if (!role) return json({ ok: false, error: 'Немає доступу до робочого простору' }, 403)
  }

  const to = typeof body?.to === 'string' && ISO.test(body.to) ? body.to : kyivDay(1)
  let from = kyivDay(-14)
  if (typeof body?.from === 'string' && ISO.test(body.from)) {
    if (role !== 'owner' && role !== 'cron') return json({ ok: false, error: 'Дозавантажувати історію курсів може лише власник' }, 403)
    from = body.from
  }
  if (from > to) return json({ ok: false, error: 'Початок періоду пізніше за кінець' }, 400)

  const { data: accs } = await admin.from('ad_accounts').select('currency')
  const codes = [...new Set([...BASE_CODES, ...(accs ?? []).map(a => String(a.currency).toUpperCase())])].filter(c => /^[A-Z]{3}$/.test(c) && c !== 'UAH')

  const saved: Record<string, number> = {}
  const errors: string[] = []
  for (const code of codes) {
    // НБУ віддає не більше року за запит — ділимо період на шматки
    for (let a = from; a <= to; a = addDays(a, 366)) {
      const b = addDays(a, 365) < to ? addDays(a, 365) : to
      try {
        const rows = await fetchRange(code, a, b)
        if (rows.length) {
          const { error } = await admin.from('fx_rates').upsert(rows.map(r => ({ ...r, fetched_at: new Date().toISOString() })), { onConflict: 'code,day' })
          if (error) throw new Error(error.message)
        }
        saved[code] = (saved[code] ?? 0) + rows.length
      } catch (e) {
        errors.push(`${code} ${a}…${b}: ${(e as Error).message}`)
      }
    }
  }
  const { data: last } = await admin.from('fx_rates').select('code, day, uah').in('code', codes).order('day', { ascending: false }).limit(codes.length * 3)
  const latest: Record<string, { day: string; uah: number }> = {}
  for (const r of last ?? []) if (!latest[r.code]) latest[r.code] = { day: r.day, uah: Number(r.uah) }

  return json({ ok: errors.length === 0, from, to, codes, saved, latest, ...(errors.length ? { error: errors.join('; ') } : {}) }, errors.length && !Object.values(saved).some(Boolean) ? 502 : 200)
})
