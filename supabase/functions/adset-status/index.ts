// Вимкнення / увімкнення групи оголошень запуску в Meta Ads.
// Тіло запиту: { "launch_id": 123, "status": "PAUSED" | "ACTIVE" } — змінити статус групи;
//              { "launch_id": 123, "ad_id": "…", "status": "PAUSED" | "ACTIVE" } — змінити статус одного оголошення групи
//                (оголошення має належати групі запуску; кеш launch_ads оновлюється);
//              { "check": true } — лише перевірити, чи має токен право на зміни (ads_management), нічого не змінюючи.
// Змінювати можуть власник і редактори. Токен Meta — у секреті META_ACCESS_TOKEN (потрібне право ads_management).
// Після зміни оновлює launch_stats.adset_status і launches.meta_status, пише дію в журнал.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
/**
 * Чи бачить учасник запуск. Запит іде від його імені, тож діють ті самі правила доступу бази (RLS):
 * межа даних робочого простору й обмеження учасника за роками або номерами запусків.
 */
async function seesLaunch(jwt: string, id: number): Promise<boolean> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data } = await db.from('launches').select('id').eq('id', id).maybeSingle()
  return !!data
}

const GRAPH = `https://graph.facebook.com/${Deno.env.get('META_API_VERSION') ?? 'v26.0'}`
const ADSET_ID = /^\d{13,18}$/
const AD_ID = /^\d{6,25}$/

class MetaError extends Error {}

async function graph(url: string, init?: RequestInit) {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body?.error) {
    const err = body?.error ?? {}
    if (err.code === 190) throw new MetaError('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
    if (err.code === 200 || err.code === 10 || /permission/i.test(err.message ?? ''))
      throw new MetaError('У токена Meta немає права змінювати рекламу (ads_management) — оновіть секрет META_ACCESS_TOKEN')
    throw new MetaError(err.error_user_msg ?? err.message ?? `HTTP ${res.status}`)
  }
  return body
}

/** Текст для колонки «Статус групи у кабінеті META» (як у refresh-spend). */
function statusText(eff: string | undefined, configured: string | undefined): string | null {
  if (!eff) return null
  if (configured === 'PAUSED' || eff === 'PAUSED' || eff === 'ADSET_PAUSED') return 'Стоп (Статус показа: Выкл.)'
  if (eff === 'CAMPAIGN_PAUSED') return 'Стоп (Статус показа: Показ кампании прекращен)'
  if (eff === 'ACTIVE') return 'Активна (Статус показа: Активно)'
  if (eff === 'PENDING_REVIEW' || eff === 'IN_PROCESS') return 'Активна (Статус показа: На проверке)'
  if (eff === 'ARCHIVED') return 'Стоп (Статус показа: В архиве)'
  if (eff === 'DELETED') return 'Стоп (Статус показа: Удалено)'
  return `Стоп (Статус показа: ${eff})`
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: authData } = await admin.auth.getUser(jwt)
  const caller = authData?.user
  if (!caller) return json({ error: 'Потрібно увійти' }, 401)
  const { data: me } = await admin.from('workspace_members').select('role, email').eq('user_id', caller.id).maybeSingle()
  if (!me) return json({ error: 'Немає доступу до робочого простору' }, 403)

  const token = Deno.env.get('META_ACCESS_TOKEN')
  if (!token) return json({ error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' }, 500)

  const body = await req.json().catch(() => ({}))

  // Перевірка прав токена — без жодних змін у кабінеті
  if (body.check) {
    try {
      const perms = await graph(`${GRAPH}/me/permissions?access_token=${encodeURIComponent(token)}`)
      const granted = (perms.data ?? []).filter((p: { status: string }) => p.status === 'granted').map((p: { permission: string }) => p.permission)
      return json({ ok: true, can_manage: granted.includes('ads_management'), permissions: granted })
    } catch (e) {
      return json({ ok: false, error: (e as Error).message })
    }
  }

  if (me.role !== 'owner' && me.role !== 'editor') return json({ error: 'Вимикати рекламу можуть власник і редактори' }, 403)
  const { launch_id, status } = body
  if (!Number.isInteger(launch_id)) return json({ error: 'Потрібен launch_id' }, 400)
  if (status !== 'PAUSED' && status !== 'ACTIVE') return json({ error: 'status має бути PAUSED або ACTIVE' }, 400)

  const { data: launch } = await admin.from('launches')
    .select('id, row_no, source, event_name, city, event_date, adset_id, meta_status').eq('id', launch_id).maybeSingle()
  if (!launch || !(await seesLaunch(jwt, launch_id))) return json({ error: 'Запуск не знайдено' }, 404)
  const adset = (launch.adset_id ?? '').trim()
  if (!ADSET_ID.test(adset)) return json({ ok: false, error: adset ? 'Невідомий формат ID групи' : 'У запуску немає ID групи' })
  const launchInfo = { id: launch.id, row_no: launch.row_no, source: launch.source, event_name: launch.event_name, city: launch.city, event_date: launch.event_date }

  // Одне оголошення групи
  if (body.ad_id !== undefined) {
    const adId = String(body.ad_id).trim()
    if (!AD_ID.test(adId)) return json({ error: 'Некоректний ID оголошення' }, 400)
    const q = new URLSearchParams({ fields: 'name,adset_id,effective_status,status', access_token: token })
    try {
      const before = await graph(`${GRAPH}/${adId}?${q}`)
      if (String(before.adset_id ?? '') !== adset) return json({ ok: false, error: 'Оголошення не належить групі цього запуску' })
      if (before.status !== status) {
        await graph(`${GRAPH}/${adId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ status, access_token: token }),
        })
      }
      const after = await graph(`${GRAPH}/${adId}?${q}`)
      // Оновлюємо кеш оголошень картки, щоб не чекати повного перезавантаження з Meta
      const { data: cache } = await admin.from('launch_ads').select('ads').eq('launch_id', launch_id).maybeSingle()
      if (Array.isArray(cache?.ads)) {
        const ads = cache.ads.map((a: Record<string, unknown>) =>
          String(a.id) === adId ? { ...a, status: after.status ?? a.status, effective_status: after.effective_status ?? a.effective_status } : a)
        const { error } = await admin.from('launch_ads').update({ ads }).eq('launch_id', launch_id)
        if (error) console.error('launch_ads', error.message)
      }
      const { error: logErr } = await admin.from('activity_log').insert({
        user_id: caller.id,
        actor_email: me.email ?? caller.email,
        action: status === 'PAUSED' ? 'ad.pause' : 'ad.activate',
        details: { launch: launchInfo, adset_id: adset, ad_id: adId, ad_name: after.name ?? before.name ?? null, from: before.effective_status ?? null, to: after.effective_status ?? null },
      })
      if (logErr) console.error('activity_log', logErr.message)
      return json({ ok: true, ad_id: adId, status: after.status ?? null, effective_status: after.effective_status ?? null })
    } catch (e) {
      const msg = (e as Error).message
      return e instanceof MetaError ? json({ ok: false, error: msg }) : json({ error: msg }, 500)
    }
  }

  try {
    const before = await graph(`${GRAPH}/${adset}?${new URLSearchParams({ fields: 'effective_status,status', access_token: token })}`)
    if (before.status !== status) {
      await graph(`${GRAPH}/${adset}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ status, access_token: token }),
      })
    }
    const after = await graph(`${GRAPH}/${adset}?${new URLSearchParams({ fields: 'effective_status,status', access_token: token })}`)

    const now = new Date().toISOString()
    const text = statusText(after.effective_status, after.status)
    await admin.from('launch_stats').update({ adset_status: after.effective_status ?? null, synced_at: now }).eq('launch_id', launch_id)
    if (text && text !== launch.meta_status) {
      const { error } = await admin.from('launches').update({ meta_status: text }).eq('id', launch_id)
      if (error) console.error('launches', error.message)
    }
    const { error: logErr } = await admin.from('activity_log').insert({
      user_id: caller.id,
      actor_email: me.email ?? caller.email,
      action: status === 'PAUSED' ? 'adset.pause' : 'adset.activate',
      details: {
        launch: launchInfo,
        adset_id: adset,
        from: before.effective_status ?? null,
        to: after.effective_status ?? null,
      },
    })
    if (logErr) console.error('activity_log', logErr.message)
    return json({ ok: true, adset_status: after.effective_status ?? null, configured_status: after.status ?? null, meta_status: text })
  } catch (e) {
    const msg = (e as Error).message
    return e instanceof MetaError ? json({ ok: false, error: msg }) : json({ error: msg }, 500)
  }
})
