// Оновлення з Meta Ads для майбутніх подій і тих, що минули за останні RECENT_DAYS днів
// (з { "missing": true } — для всіх запусків з групою, де витрат ще немає або 0):
// «Витрачено», перший і останній день з показами, статус групи в кабінеті.
// Викликати можуть власник і редактори. Токен Meta (ads_read) — у секреті META_ACCESS_TOKEN.
// Щодня о 9:00 за Києвом функцію викликає pg_cron (заголовок x-cron-token = app_settings.cron_token, тіло { "cron": true }).
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

const GRAPH = `https://graph.facebook.com/${Deno.env.get('META_API_VERSION') ?? 'v26.0'}`
const CHUNK = 100 // ID груп в одному фільтрі
const RECENT_DAYS = 14 // минулі події, по яких ще дотягуємо витрати

/**
 * Кабінет кожної групи оголошень: з кешу adset_accounts, невідомі — через Graph API (?ids=…&fields=account_id).
 * Повертає лише групи з активних кабінетів «Налаштувань»; решта — в `unknown` з поясненням.
 */
// deno-lint-ignore no-explicit-any
async function accountsOf(admin: any, ids: string[], token: string) {
  const { data: accs, error } = await admin.from('ad_accounts').select('id,currency').eq('active', true).order('position').order('id')
  if (error) throw new Error('Не вдалося прочитати кабінети з налаштувань: ' + error.message)
  const active = new Set<string>((accs ?? []).map((a: { id: string }) => a.id))
  // Валюта кожного кабінету; основна — першого активного (у ній рахуємо підсумки звіту)
  const curOf = new Map<string, string>((accs ?? []).map((a: { id: string; currency: string }) => [a.id, a.currency]))
  const base: string = accs?.[0]?.currency ?? 'USD'
  const known = new Map<string, string>()
  const uniq = [...new Set(ids.filter(id => /^\d+$/.test(id)))]
  for (let i = 0; i < uniq.length; i += 300) {
    const { data } = await admin.from('adset_accounts').select('adset_id,account_id').in('adset_id', uniq.slice(i, i + 300))
    for (const r of (data ?? []) as { adset_id: string; account_id: string }[]) known.set(r.adset_id, r.account_id)
  }
  const found: { adset_id: string; account_id: string }[] = []
  const lookup = async (part: string[]): Promise<void> => {
    const res = await fetch(`${GRAPH}/?${new URLSearchParams({ ids: part.join(','), fields: 'account_id', access_token: token })}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
    // deno-lint-ignore no-explicit-any
    const body: any = res ? await res.json().catch(() => null) : null
    if (res?.ok && body) {
      for (const id of part) if (body[id]?.account_id) found.push({ adset_id: id, account_id: String(body[id].account_id) })
      return
    }
    // Пакет падає через одну недоступну групу — ділимо навпіл
    if (part.length > 1 && body?.error?.code !== 190) {
      const h = Math.ceil(part.length / 2)
      await lookup(part.slice(0, h))
      await lookup(part.slice(h))
    }
  }
  const missing = uniq.filter(id => !known.has(id))
  for (let i = 0; i < missing.length; i += 50) await lookup(missing.slice(i, i + 50))
  // Meta інколи не віддає account_id щойно створених груп через ?ids= — шукаємо їх у списку груп кожного активного кабінету
  const rest = missing.filter(id => !found.some(f => f.adset_id === id))
  for (const acc of active) {
    const left = rest.filter(id => !found.some(f => f.adset_id === id))
    for (let i = 0; i < left.length; i += 50) {
      const part = left.slice(i, i + 50)
      let next: string | null = `${GRAPH}/act_${acc}/adsets?${new URLSearchParams({
        fields: 'id',
        filtering: JSON.stringify([{ field: 'id', operator: 'IN', value: part }]),
        limit: '100',
        access_token: token,
      })}`
      while (next) {
        const res = await fetch(next, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
        // deno-lint-ignore no-explicit-any
        const body: any = res ? await res.json().catch(() => null) : null
        if (!res?.ok || !body) break
        for (const r of (body.data ?? []) as { id: string }[]) if (part.includes(r.id)) found.push({ adset_id: r.id, account_id: acc })
        next = body.paging?.next ?? null
      }
    }
  }
  if (found.length) {
    await admin.from('adset_accounts').upsert(found)
    for (const f of found) known.set(f.adset_id, f.account_id)
  }
  const accOf = new Map<string, string>()
  const unknown: { id: string; error: string }[] = []
  for (const id of ids) {
    const acc = known.get(id)
    if (acc && active.has(acc)) accOf.set(id, acc)
    else unknown.push({ id, error: acc ? `Кабінет ${acc} вимкнено або не додано в «Налаштуваннях»` : 'Групу не знайдено в жодному доступному кабінеті' })
  }
  return { accOf, unknown, curOf, base }
}

/** Останні курси НБУ (гривень за 1 одиницю) — для підсумків звіту в основній валюті, коли кабінети в різних валютах. */
// deno-lint-ignore no-explicit-any
async function latestRates(admin: any): Promise<Map<string, number>> {
  const { data } = await admin.from('fx_rates').select('code,uah').order('day', { ascending: false }).limit(60)
  const m = new Map<string, number>([['UAH', 1]])
  for (const r of (data ?? []) as { code: string; uah: number }[]) if (!m.has(r.code)) m.set(r.code, Number(r.uah))
  return m
}

type Row = { adset_id?: string; spend?: string }

/** Паралельно виконує задачі, не більше `n` одночасно. */
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++])
  }))
}

/** Запит до Graph API з тайм-аутом: зависла відповідь Meta не повинна з'їсти ліміт функції. */
async function graph(url: string): Promise<{ ok: boolean; status: number; body: any }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(40_000) })
    return { ok: res.ok, status: res.status, body: await res.json() }
  } catch (e) {
    return { ok: false, status: 0, body: { error: { message: `Meta не відповіла: ${(e as Error).message}` } } }
  }
}

/** Витрати за весь час по групах оголошень: id -> USD (групи без показів у відповідь не потрапляють). */
async function fetchSpend(ids: string[], accOf: Map<string, string>, unknown: { id: string; error: string }[], token: string) {
  const spend = new Map<string, number>()
  const failed: { id: string; error: string }[] = [...unknown]
  const byAccount = new Map<string, string[]>()
  for (const id of ids) {
    const acc = accOf.get(id)
    if (acc) byAccount.set(acc, [...(byAccount.get(acc) ?? []), id])
  }

  const jobs: { acc: string; part: string[] }[] = []
  for (const [acc, list] of byAccount) for (let i = 0; i < list.length; i += CHUNK) jobs.push({ acc, part: list.slice(i, i + CHUNK) })
  let tokenError = false
  await pool(jobs, 4, async ({ acc, part }) => {
    const params = new URLSearchParams({
      level: 'adset',
      date_preset: 'maximum',
      fields: 'adset_id,spend',
      filtering: JSON.stringify([{ field: 'adset.id', operator: 'IN', value: part }]),
      limit: '500',
      access_token: token,
    })
    let next: string | null = `${GRAPH}/act_${acc}/insights?${params}`
    while (next) {
      const res = await graph(next)
      const body = res.body
      if (!res.ok) {
        if (body?.error?.code === 190) tokenError = true
        const error = body?.error?.message ?? `HTTP ${res.status}`
        for (const id of part) failed.push({ id, error })
        return
      }
      for (const r of (body.data ?? []) as Row[]) if (r.adset_id) spend.set(r.adset_id, Number(r.spend ?? 0))
      next = body.paging?.next ?? null
    }
  })
  if (tokenError) throw new Error('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
  return { spend, failed }
}

type AdsetInfo = {
  effective_status?: string
  configured_status?: string
  start_time?: string
  end_time?: string
  campaign?: { effective_status?: string }
  learning_stage_info?: { status?: string }
}

/** Налаштування груп: id -> дані; групи, яких немає в кабінеті (помилка 100), — у missing. */
async function fetchAdsets(ids: string[], token: string, deadline: number) {
  const info = new Map<string, AdsetInfo>()
  const missing = new Set<string>()
  const fields = 'effective_status,configured_status,start_time,end_time,campaign{effective_status},learning_stage_info{status}'
  const one = async (id: string) => {
    if (Date.now() > deadline) return
    const res = await graph(`${GRAPH}/${id}?${new URLSearchParams({ fields, access_token: token })}`)
    const body = res.body
    if (res.ok) info.set(id, body)
    else if (body?.error?.code === 100) missing.add(id) // групу видалено або немає доступу
  }
  const parts: string[][] = []
  for (let i = 0; i < ids.length; i += 50) parts.push(ids.slice(i, i + 50))
  let tokenError = false
  await pool(parts, 4, async part => {
    if (Date.now() > deadline) return
    const res = await graph(`${GRAPH}/?${new URLSearchParams({ ids: part.join(','), fields, access_token: token })}`)
    const body = res.body
    if (res.ok) {
      for (const id of part) if (body[id]) info.set(id, body[id])
    } else if (body?.error?.code === 190) tokenError = true
    // Пакет падає через одну недоступну групу — тоді поштучно
    else await pool(part, 10, one)
  })
  if (tokenError) throw new Error('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
  return { info, missing }
}

/**
 * Перший і останній день з показами по групах. Щоб уміститися в ліміт часу функції, денну статистику
 * беремо не за весь час, а від уже відомої дати першого показу (мінус тиждень запасу); групи без неї — за весь час.
 * Пакети йдуть паралельно; що не встигло до `deadline` — пропускаємо (дати лишаються як були).
 */
async function fetchImpressionDays(ids: string[], accOf: Map<string, string>, knownFirst: Map<string, string | null>, token: string, deadline: number) {
  const days = new Map<string, { first: string; last: string }>()
  let incomplete = 0
  const byAccount = new Map<string, string[]>()
  for (const id of ids) {
    const acc = accOf.get(id)
    if (acc) byAccount.set(acc, [...(byAccount.get(acc) ?? []), id])
  }
  const DAY_CHUNK = 40
  const jobs: { acc: string; part: string[]; since: string | null }[] = []
  for (const [acc, list] of byAccount) {
    // Сортуємо за відомою датою першого показу — тоді вікна пакетів вузькі
    const sorted = [...list].sort((a, b) => (knownFirst.get(a) ?? '').localeCompare(knownFirst.get(b) ?? ''))
    for (let i = 0; i < sorted.length; i += DAY_CHUNK) {
      const part = sorted.slice(i, i + DAY_CHUNK)
      const firsts = part.map(id => knownFirst.get(id))
      const since = firsts.some(f => !f) ? null : new Date(Date.parse(firsts.sort()[0]!) - 7 * 86_400_000).toISOString().slice(0, 10)
      jobs.push({ acc, part, since })
    }
  }
  const until = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })
  await pool(jobs, 6, async ({ acc, part, since }) => {
    const local = new Map<string, { first: string; last: string }>()
    let next: string | null = `${GRAPH}/act_${acc}/insights?${new URLSearchParams({
      level: 'adset',
      ...(since ? { time_range: JSON.stringify({ since, until }) } : { date_preset: 'maximum' }),
      time_increment: '1',
      fields: 'adset_id,impressions',
      filtering: JSON.stringify([{ field: 'adset.id', operator: 'IN', value: part }]),
      limit: '1000',
      access_token: token,
    })}`
    while (next) {
      if (Date.now() > deadline) return void incomplete++
      const res = await graph(next)
      const body = res.body
      if (!res.ok) return void incomplete++
      for (const r of body.data ?? []) {
        if (!r.adset_id || !(Number(r.impressions) > 0)) continue
        const d = local.get(r.adset_id)
        if (!d) local.set(r.adset_id, { first: r.date_start, last: r.date_start })
        else {
          if (r.date_start < d.first) d.first = r.date_start
          if (r.date_start > d.last) d.last = r.date_start
        }
      }
      next = body.paging?.next ?? null
    }
    for (const [id, d] of local) days.set(id, d)
  })
  return { days, incomplete }
}

/** Статус групи у форматі колонки «Статус групи у кабінеті META». */
function statusText(a: AdsetInfo | undefined, missing: boolean): string | null {
  if (missing) return 'Не знайдено в кабінеті'
  if (!a) return null
  const eff = a.effective_status
  const now = Date.now()
  const ended = a.end_time ? Date.parse(a.end_time) < now : false
  if (eff === 'ARCHIVED') return 'Стоп (Статус показа: В архиве)'
  if (eff === 'DELETED') return 'Стоп (Статус показа: Удалено)'
  if (a.configured_status === 'PAUSED' || eff === 'PAUSED' || eff === 'ADSET_PAUSED') return 'Стоп (Статус показа: Выкл.)'
  if (ended) return 'Стоп (Статус показа: Завершена)'
  if (eff === 'CAMPAIGN_PAUSED' || a.campaign?.effective_status === 'PAUSED') return 'Стоп (Статус показа: Показ кампании прекращен)'
  if (eff === 'ACTIVE') {
    if (a.start_time && Date.parse(a.start_time) > now) return 'Активна (Статус показа: Запланирована)'
    if (a.learning_stage_info?.status === 'LEARNING') return 'Активна (Статус показа: Обучение)'
    return 'Активна (Статус показа: Активно)'
  }
  if (eff === 'WITH_ISSUES' || eff === 'DISAPPROVED') return `Стоп (Статус показа: ${eff === 'DISAPPROVED' ? 'Отклонено' : 'Ошибка'})`
  if (eff === 'PENDING_REVIEW' || eff === 'IN_PROCESS') return 'Активна (Статус показа: На проверке)'
  return eff ? `Стоп (Статус показа: ${eff})` : null
}

/** Учасник з обмеженим доступом (лише певні роки або номери запусків); власник бачить усе. */
const limited = (m: { role: string; access_years?: number[] | null; access_launches?: string[] | null } | null) =>
  !!m && m.role !== 'owner' && ((m.access_years?.length ?? 0) > 0 || (m.access_launches?.length ?? 0) > 0)

Deno.serve(async req => {
  const started = Date.now()
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const body = await req.json().catch(() => ({}))
  // Щоденний запуск з pg_cron: перевіряємо токен і годину (cron стартує о 06:00 і 07:00 UTC — одна з них 9:00 у Києві)
  const cronToken = req.headers.get('x-cron-token')
  let caller: { id: string; email?: string } | null = null
  let me: { role: string; email: string | null; access_years?: number[] | null; access_launches?: string[] | null } | null = null
  if (cronToken) {
    const { data: t } = await admin.from('app_settings').select('value').eq('key', 'cron_token').maybeSingle()
    if (!t?.value || t.value !== cronToken) return json({ error: 'Невірний токен' }, 401)
    const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }))
    if (body?.force !== true && hour !== 9) return json({ ok: true, skipped: true, reason: `у Києві ${hour}:00, оновлення о 9:00` })
  } else {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: authData } = await admin.auth.getUser(jwt)
    caller = authData?.user ?? null
    if (!caller) return json({ error: 'Потрібно увійти' }, 401)
    const { data: m } = await admin.from('workspace_members').select('role, email, access_years, access_launches').eq('user_id', caller.id).maybeSingle()
    me = m
    if (me?.role !== 'owner' && me?.role !== 'editor') return json({ error: 'Оновлювати витрати можуть власник і редактори' }, 403)
    if (limited(me)) return json({ error: 'Учасники з обмеженим доступом до запусків не можуть оновлювати дані всього простору' }, 403)
  }
  const mode: 'cron' | 'manual' = cronToken ? 'cron' : 'manual'

  const token = Deno.env.get('META_ACCESS_TOKEN')
  if (!token) return json({ error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' }, 500)

  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' })
  const from = new Date(Date.parse(today) - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10)
  // { "missing": true } — усі запуски з групою Meta без витрат (порожньо або 0), незалежно від дати події
  const missing = body?.missing === true
  let query = admin
    .from('launches')
    .select('id, row_no, source, event_name, city, event_date, adset_id, spent_usd, meta_status, first_impression_date, last_impression_date, adset_end')
    .not('adset_id', 'is', null)
    .neq('adset_id', '')
  query = missing ? query.or('spent_usd.is.null,spent_usd.eq.0') : query.gte('event_date', from)
  const { data: rows, error } = await query
  if (error) return json({ error: error.message }, 500)

  const ids = [...new Set(rows.map(r => r.adset_id!.trim()).filter(id => /^\d{10,20}$/.test(id)))]
  const knownFirst = new Map<string, string | null>()
  for (const r of rows) {
    const id = r.adset_id!.trim()
    const f = r.first_impression_date as string | null
    // Одна група на кілька запусків: беремо найранішу дату; якщо хоч в одному її немає — невідома
    if (!knownFirst.has(id)) knownFirst.set(id, f)
    else {
      const prev = knownFirst.get(id)
      knownFirst.set(id, prev && f ? (prev < f ? prev : f) : null)
    }
  }
  const deadline = started + 90_000 // ліміт функції ~150 с: лишаємо час на запис у базу
  let result: Awaited<ReturnType<typeof fetchSpend>>
  let adsets: Awaited<ReturnType<typeof fetchAdsets>>
  let impressions: Awaited<ReturnType<typeof fetchImpressionDays>>
  let money!: { accOf: Map<string, string>; curOf: Map<string, string>; base: string; rates: Map<string, number> }
  try {
    const timed = <T,>(name: string, p: Promise<T>) => p.finally(() => console.log(`${name}: ${Date.now() - started} ms`))
    const { accOf, unknown, curOf, base } = await timed('accounts', accountsOf(admin, ids, token))
    money = { accOf, curOf, base, rates: await latestRates(admin) }
    ;[result, adsets, impressions] = await Promise.all([
      timed('spend', fetchSpend(ids, accOf, unknown, token)),
      timed('adsets', fetchAdsets(ids, token, deadline)),
      timed('days', fetchImpressionDays(ids, accOf, knownFirst, token, deadline)),
    ])
  } catch (e) {
    return json({ error: (e as Error).message }, 502)
  }

  const now = new Date().toISOString()
  const snap = (r: (typeof rows)[number]) => ({ id: r.id, row_no: r.row_no, source: r.source, event_name: r.event_name, city: r.city, event_date: r.event_date })
  const changes: (ReturnType<typeof snap> & { from: number | null; to: number; currency: string })[] = []
  // Сума у валюті кабінету групи → основна валюта (за останнім курсом НБУ; якщо курсу немає — без перерахунку)
  const curOfAdset = (id: string) => money.curOf.get(money.accOf.get(id) ?? '') ?? money.base
  const toBase = (v: number, cur: string) => {
    if (cur === money.base) return v
    const a = money.rates.get(cur), b = money.rates.get(money.base)
    return a && b ? (v * a) / b : v
  }
  let total = 0
  let before = 0
  let noImpressions = 0
  const statusChanges: (ReturnType<typeof snap> & { from: string | null; to: string })[] = []
  let datesUpdated = 0
  const days = impressions.days
  const patches: { id: number; patch: Record<string, unknown> }[] = []
  for (const r of rows) {
    const id = r.adset_id!.trim()
    const patch: Record<string, unknown> = {}

    // Статус групи і дні з показами
    const st = statusText(adsets.info.get(id), adsets.missing.has(id))
    if (st && st !== r.meta_status) {
      patch.meta_status = st
      statusChanges.push({ ...snap(r), from: r.meta_status, to: st })
    }
    // Планове завершення за розкладом групи (end_time); групи без дати завершення — null
    const info = adsets.info.get(id)
    if (info) {
      const end = info.end_time ? new Date(info.end_time).toISOString() : null
      const prevEnd = r.adset_end ? new Date(r.adset_end as string).toISOString() : null
      if (end !== prevEnd) patch.adset_end = end
    }
    const d = days.get(id)
    if (d && (d.first !== r.first_impression_date || d.last !== r.last_impression_date)) {
      patch.first_impression_date = d.first
      patch.last_impression_date = d.last
      datesUpdated++
    }

    // Витрати. Немає рядка в статистиці = показів ще не було; наявну ненульову суму не затираємо
    const spendFailed = result.failed.some(f => f.id === id)
    const v = result.spend.get(id)
    if (!spendFailed && !(v === undefined && Number(r.spent_usd) > 0)) {
      if (v === undefined) noImpressions++
      const spent = Math.round((v ?? 0) * 100) / 100
      const cur = curOfAdset(id)
      total += toBase(spent, cur)
      before += toBase(Number(r.spent_usd ?? 0), cur)
      patch.spent_synced_at = now
      if (Number(r.spent_usd) !== spent || r.spent_usd === null) {
        patch.spent_usd = spent
        changes.push({ ...snap(r), from: r.spent_usd === null ? null : Number(r.spent_usd), to: spent, currency: cur })
      }
    }
    if (Object.keys(patch).length) patches.push({ id: r.id, patch })
  }
  // Запис пачками паралельно (послідовно сотні update'ів — десятки секунд)
  let upErr: string | null = null
  await pool(patches, 10, async ({ id, patch }) => {
    const { error } = await admin.from('launches').update(patch).eq('id', id)
    if (error) upErr = error.message
  })
  if (upErr) return json({ error: upErr }, 500)
  console.log(`saved ${patches.length}: ${Date.now() - started} ms`)

  if (ids.length && result.failed.length === ids.length)
    return json({ error: `Meta не повернула дані: ${result.failed[0].error}`, failed: result.failed }, 502)

  const round = (n: number) => Math.round(n * 100) / 100
  changes.sort((a, b) => Math.abs(toBase(b.to - (b.from ?? 0), b.currency)) - Math.abs(toBase(a.to - (a.from ?? 0), a.currency)))
  // Групи, яких Meta не віддала, — з подіями, до яких вони прив'язані
  const failed = result.failed.map(f => ({ ...f, launches: rows.filter(r => r.adset_id!.trim() === f.id).map(snap) }))
  const report = {
    mode,
    from,
    checked: rows.length,
    adsets: ids.length,
    updated: changes.length,
    no_impressions: noImpressions,
    total: round(total),
    delta: round(total - before),
    /** валюта total і delta; changes[].currency — валюта кабінету кожної групи */
    currency: money.base,
    converted: changes.some(c => c.currency !== money.base) || new Set(money.curOf.values()).size > 1,
    changes,
    failed,
    status_updated: statusChanges.length,
    status_changes: statusChanges,
    dates_updated: datesUpdated,
    dates_incomplete: impressions.incomplete > 0,
    synced_at: now,
  }

  // Журнал дій: міні-звіт оновлення (окремі рядки, змінені сервісом, тригер не пише)
  const { error: logErr } = await admin.from('activity_log').insert({
    user_id: caller?.id ?? null,
    actor_email: caller ? me?.email ?? caller.email : 'Автоматично · щодня о 9:00',
    action: 'spend.refresh',
    details: { ...report, failed: failed.length, changes: changes.slice(0, 200), failed_items: failed.slice(0, 50), status_changes: statusChanges.slice(0, 200) },
  })
  if (logErr) console.error('activity_log', logErr.message)
  return json(report)
})
