// Подробиці групи оголошень запуску з Meta Ads (тільки читання): налаштування групи (бюджет, оптимізація,
// таргетинг, плейсменти, кампанія) і кожне оголошення — статус, тексти, заголовки, посилання, CTA, UTM,
// картинки крео, статистика за весь час. Тіло запиту: { "launch_id": 123 }. Результат — у launch_ads.
// Викликати може будь-який учасник. Токен Meta — у секреті META_ACCESS_TOKEN.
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
/**
 * Кабінет кожної групи оголошень: з кешу adset_accounts, невідомі — через Graph API (?ids=…&fields=account_id).
 * Повертає лише групи з активних кабінетів «Налаштувань»; решта — в `unknown` з поясненням.
 */
// deno-lint-ignore no-explicit-any
async function accountsOf(admin: any, ids: string[], token: string) {
  const { data: accs, error } = await admin.from('ad_accounts').select('id').eq('active', true)
  if (error) throw new Error('Не вдалося прочитати кабінети з налаштувань: ' + error.message)
  const active = new Set<string>((accs ?? []).map((a: { id: string }) => a.id))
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
  return { accOf, unknown }
}
const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase']

class MetaError extends Error {}

// deno-lint-ignore no-explicit-any
type Any = any

async function get(path: string, params: Record<string, string>, token: string): Promise<Any> {
  const res = await fetch(`${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: token })}`, { signal: AbortSignal.timeout(40_000) })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body?.error) {
    if (body?.error?.code === 190) throw new MetaError('Токен Meta недійсний або прострочений — оновіть секрет META_ACCESS_TOKEN')
    throw new MetaError(body?.error?.error_user_msg ?? body?.error?.message ?? `HTTP ${res.status}`)
  }
  return body
}
async function getAll(path: string, params: Record<string, string>, token: string): Promise<Any[]> {
  const out: Any[] = []
  let body = await get(path, params, token)
  out.push(...(body.data ?? []))
  while (body.paging?.next) {
    const res = await fetch(body.paging.next, { signal: AbortSignal.timeout(40_000) })
    body = await res.json().catch(() => ({}))
    // Неповний список не зберігаємо як повний: збій на будь-якій сторінці — помилка всього запиту
    // (попередні збережені оголошення лишаються, у картці показується причина)
    if (!res.ok || body?.error) throw new MetaError('Meta віддала дані не повністю: ' + (body?.error?.error_user_msg ?? body?.error?.message ?? `HTTP ${res.status}`) + '. Спробуйте оновити ще раз')
    out.push(...(body.data ?? []))
  }
  return out
}
/** Необов'язковий запит: помилка (немає прав тощо) не валить усю відповідь. */
const soft = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

const num = (v: unknown) => (v === undefined || v === null || v === '' ? 0 : Number(v))
const money = (minor: unknown) => (minor === undefined || minor === null || minor === '' ? null : Number(minor) / 100)
const SYMBOL: Record<string, string> = { USD: '$', EUR: '€', UAH: '₴', PLN: 'zł', GBP: '£', CZK: 'Kč', CHF: 'CHF' }
/** Сума у валюті кабінету: «$12» для долара, «12 zł» для інших. */
const moneyFmt = (cur: string) => (n: number | null) => {
  if (n === null) return null
  const t = n.toLocaleString('uk-UA', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })
  const s = SYMBOL[cur] ?? cur
  return cur === 'USD' ? s + t : `${t} ${s}`
}
const purchases = (a: { action_type: string; value: string }[] | undefined) => {
  for (const t of PURCHASE) {
    const hit = a?.find(x => x.action_type === t)
    if (hit) return Number(hit.value)
  }
  return 0
}
const kyiv = (iso: string | undefined | null) =>
  iso ? new Date(iso).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null

const OBJECTIVE: Record<string, string> = {
  OUTCOME_SALES: 'Продажі', OUTCOME_TRAFFIC: 'Трафік', OUTCOME_AWARENESS: 'Впізнаваність', OUTCOME_ENGAGEMENT: 'Взаємодія',
  OUTCOME_LEADS: 'Потенційні клієнти', OUTCOME_APP_PROMOTION: 'Просування застосунку', CONVERSIONS: 'Конверсії',
  LINK_CLICKS: 'Кліки за посиланням', REACH: 'Охоплення', BRAND_AWARENESS: 'Впізнаваність бренду', POST_ENGAGEMENT: 'Взаємодія з дописом',
  VIDEO_VIEWS: 'Перегляди відео', MESSAGES: 'Повідомлення',
}
const OPTIMIZATION: Record<string, string> = {
  OFFSITE_CONVERSIONS: 'Конверсії на сайті', LINK_CLICKS: 'Кліки за посиланням', LANDING_PAGE_VIEWS: 'Перегляди цільової сторінки',
  REACH: 'Охоплення', IMPRESSIONS: 'Покази', THRUPLAY: 'Перегляди відео (ThruPlay)', POST_ENGAGEMENT: 'Взаємодія з дописом',
  VALUE: 'Цінність конверсій', CONVERSATIONS: 'Розмови', AD_RECALL_LIFT: 'Запам’ятовуваність реклами', QUALITY_LEAD: 'Якісні ліди',
  LEAD_GENERATION: 'Ліди', PROFILE_VISIT: 'Відвідування профілю',
}
const EVENT: Record<string, string> = {
  PURCHASE: 'Покупка', ADD_TO_CART: 'Додавання в кошик', INITIATED_CHECKOUT: 'Початок оформлення', LEAD: 'Лід',
  COMPLETE_REGISTRATION: 'Реєстрація', CONTENT_VIEW: 'Перегляд вмісту', ADD_PAYMENT_INFO: 'Платіжні дані', SEARCH: 'Пошук', OTHER: 'Інша',
}
const BILLING: Record<string, string> = { IMPRESSIONS: 'За покази (CPM)', LINK_CLICKS: 'За кліки', THRUPLAY: 'За перегляди відео' }
const BID: Record<string, string> = {
  LOWEST_COST_WITHOUT_CAP: 'Найнижча вартість (без ліміту)', COST_CAP: 'Ліміт вартості', LOWEST_COST_WITH_BID_CAP: 'Ліміт ставки',
  LOWEST_COST_WITH_MIN_ROAS: 'Мінімальний ROAS', TARGET_COST: 'Цільова вартість',
}
const CTA: Record<string, string> = {
  BUY_TICKETS: 'Купити квитки', LEARN_MORE: 'Докладніше', SHOP_NOW: 'Купити', BOOK_TRAVEL: 'Забронювати', SIGN_UP: 'Зареєструватися',
  GET_OFFER: 'Отримати пропозицію', ORDER_NOW: 'Замовити', CONTACT_US: 'Зв’язатися', SEE_MORE: 'Дивитися більше', WATCH_MORE: 'Дивитися ще',
  BOOK_NOW: 'Забронювати', GET_TICKETS: 'Отримати квитки', INTERESTED: 'Цікаво', SUBSCRIBE: 'Підписатися', NO_BUTTON: 'Без кнопки',
}
const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', audience_network: 'Audience Network', messenger: 'Messenger', threads: 'Threads' }

const uniq = (xs: unknown[]) => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(s => s.trim()))]

/** Налаштування групи у вигляді рядків «назва — значення». */
function settings(a: Any, currency = 'USD'): [string, string][] {
  const usd = moneyFmt(currency)
  const rows: [string, string | null | undefined][] = []
  const c = a.campaign ?? {}
  rows.push(['Кампанія', c.name])
  rows.push(['Ціль кампанії', c.objective ? OBJECTIVE[c.objective] ?? c.objective : null])
  rows.push(['Статус кампанії', c.effective_status])
  rows.push(['Статус групи', a.effective_status])
  const daily = money(a.daily_budget), life = money(a.lifetime_budget)
  const cDaily = money(c.daily_budget), cLife = money(c.lifetime_budget)
  rows.push(['Бюджет', daily ? `${usd(daily)} / день` : life ? `${usd(life)} на весь період` :
    cDaily ? `${usd(cDaily)} / день (бюджет кампанії)` : cLife ? `${usd(cLife)} на весь період (бюджет кампанії)` : null])
  const rem = money(a.budget_remaining)
  if (rem) rows.push(['Залишок бюджету', usd(rem)])
  rows.push(['Розклад', a.start_time ? `${kyiv(a.start_time)} → ${a.end_time ? kyiv(a.end_time) : 'без дати завершення'}` : null])
  rows.push(['Оптимізація', a.optimization_goal ? OPTIMIZATION[a.optimization_goal] ?? a.optimization_goal : null])
  const po = a.promoted_object ?? {}
  rows.push(['Подія конверсії', po.custom_event_type ? `${EVENT[po.custom_event_type] ?? po.custom_event_type}${po.pixel_id ? ` · піксель ${po.pixel_id}` : ''}` : po.pixel_id ? `піксель ${po.pixel_id}` : null])
  rows.push(['Оплата', a.billing_event ? BILLING[a.billing_event] ?? a.billing_event : null])
  const bid = a.bid_strategy ?? c.bid_strategy
  rows.push(['Стратегія ставок', bid ? `${BID[bid] ?? bid}${a.bid_amount ? ` · ${usd(money(a.bid_amount))}` : ''}` : null])
  const attr = (a.attribution_spec ?? []) as { event_type: string; window_days: number }[]
  rows.push(['Вікно атрибуції', attr.length ? attr.map(s => `${s.window_days} ${s.window_days === 1 ? 'день' : s.window_days < 5 ? 'дні' : 'днів'} після ${s.event_type === 'CLICK_THROUGH' ? 'кліку' : s.event_type === 'VIEW_THROUGH' ? 'перегляду' : 'залучення'}`).join(', ') : null])
  rows.push(['Тип переходу', a.destination_type && a.destination_type !== 'UNDEFINED' ? a.destination_type.toLowerCase() : null])

  const t = a.targeting ?? {}
  const geo = t.geo_locations ?? {}
  const dist = (x: Any) => (x.radius ? ` +${x.radius} ${x.distance_unit === 'kilometer' ? 'км' : 'миль'}` : '')
  const places = [
    ...(geo.countries ?? []),
    ...(geo.regions ?? []).map((r: Any) => r.name),
    ...(geo.cities ?? []).map((x: Any) => `${x.name}${dist(x)}`),
    ...(geo.custom_locations ?? []).map((x: Any) => `${x.name ?? x.address_string ?? `${x.latitude}, ${x.longitude}`}${dist(x)}`),
    ...(geo.places ?? []).map((x: Any) => `${x.name}${dist(x)}`),
  ]
  rows.push(['Місця', places.length ? places.join('; ') : null])
  const ex = t.excluded_geo_locations ?? {}
  const exPlaces = [...(ex.countries ?? []), ...(ex.regions ?? []).map((r: Any) => r.name), ...(ex.cities ?? []).map((x: Any) => x.name)]
  if (exPlaces.length) rows.push(['Виключені місця', exPlaces.join('; ')])
  if (geo.location_types?.length) rows.push(['Тип місцеперебування', geo.location_types.map((x: string) => (x === 'home' ? 'живуть' : x === 'recent' ? 'нещодавно були' : x === 'travel_in' ? 'подорожують' : x === 'frequently_in' ? 'часто бувають' : x)).join(', ')])
  rows.push(['Вік', t.age_min || t.age_max ? `${t.age_min ?? 18}–${t.age_max && t.age_max < 65 ? t.age_max : '65+'}` : null])
  rows.push(['Стать', t.genders?.length ? t.genders.map((g: number) => (g === 1 ? 'чоловіки' : 'жінки')).join(', ') : 'усі'])
  if (t.locales?.length) rows.push(['Мови', `${t.locales.length} обрано`])
  const aud = (t.custom_audiences ?? []).map((x: Any) => x.name ?? x.id)
  if (aud.length) rows.push(['Аудиторії', aud.join('; ')])
  const exAud = (t.excluded_custom_audiences ?? []).map((x: Any) => x.name ?? x.id)
  if (exAud.length) rows.push(['Виключені аудиторії', exAud.join('; ')])
  const flex = (t.flexible_spec ?? []).map((spec: Any) =>
    Object.values(spec).flatMap((v: Any) => (Array.isArray(v) ? v.map((x: Any) => x.name).filter(Boolean) : [])).join(', ')).filter(Boolean)
  if (flex.length) rows.push(['Інтереси й поведінка', flex.join(' · і · ')])
  const excl = Object.values(t.exclusions ?? {}).flatMap((v: Any) => (Array.isArray(v) ? v.map((x: Any) => x.name).filter(Boolean) : []))
  if (excl.length) rows.push(['Виключені інтереси', excl.join(', ')])
  const adv = t.targeting_automation?.advantage_audience
  if (adv !== undefined) rows.push(['Advantage+ аудиторія', adv ? 'увімкнено' : 'вимкнено'])
  const plats = (t.publisher_platforms ?? []) as string[]
  if (plats.length) {
    const pos = [
      ...(t.facebook_positions ?? []).map((p: string) => `FB: ${p}`),
      ...(t.instagram_positions ?? []).map((p: string) => `IG: ${p}`),
      ...(t.messenger_positions ?? []).map((p: string) => `Messenger: ${p}`),
      ...(t.audience_network_positions ?? []).map((p: string) => `AN: ${p}`),
    ]
    rows.push(['Плейсменти', `${plats.map(p => PLATFORM[p] ?? p).join(', ')}${pos.length ? ` — ${pos.join(', ').replace(/_/g, ' ')}` : ''}`])
  } else rows.push(['Плейсменти', 'Advantage+ (автоматично)'])
  if (t.device_platforms?.length) rows.push(['Пристрої', t.device_platforms.map((d: string) => (d === 'mobile' ? 'мобільні' : d === 'desktop' ? 'комп’ютери' : d)).join(', ')])
  return rows.filter((r): r is [string, string] => typeof r[1] === 'string' && r[1] !== '')
}

const CREATIVE_FIELDS = 'id,name,title,body,object_type,thumbnail_url,image_url,image_hash,video_id,call_to_action_type,link_url,object_url,url_tags,object_story_spec,asset_feed_spec,degrees_of_freedom_spec,effective_object_story_id,effective_instagram_media_id,instagram_permalink_url'
const AD_FIELDS = [
  'id', 'name', 'status', 'configured_status', 'effective_status', 'created_time', 'updated_time',
  'issues_info', 'ad_review_feedback', 'preview_shareable_link',
  `creative.thumbnail_width(720).thumbnail_height(720){${CREATIVE_FIELDS}}`,
].join(',')

/** Тексти, посилання й медіа крео з object_story_spec / asset_feed_spec / полів самого крео. */
function creativeParts(c: Any) {
  const oss = c?.object_story_spec ?? {}
  const ld = oss.link_data, vd = oss.video_data, pd = oss.photo_data
  const afs = c?.asset_feed_spec
  const texts: unknown[] = [], heads: unknown[] = [], descs: unknown[] = [], links: unknown[] = [], ctas: unknown[] = []
  const hashes: unknown[] = [], videos: unknown[] = [], pics: unknown[] = []
  if (ld) {
    texts.push(ld.message); heads.push(ld.name); descs.push(ld.description); links.push(ld.link); ctas.push(ld.call_to_action?.type)
    hashes.push(ld.image_hash); pics.push(ld.picture)
    for (const ch of ld.child_attachments ?? []) {
      heads.push(ch.name); descs.push(ch.description); links.push(ch.link); hashes.push(ch.image_hash); pics.push(ch.picture); videos.push(ch.video_id)
    }
  }
  if (vd) {
    texts.push(vd.message); heads.push(vd.title); descs.push(vd.link_description); links.push(vd.call_to_action?.value?.link); ctas.push(vd.call_to_action?.type)
    videos.push(vd.video_id); pics.push(vd.image_url); hashes.push(vd.image_hash)
  }
  if (pd) { texts.push(pd.caption); pics.push(pd.url); hashes.push(pd.image_hash) }
  if (afs) {
    for (const b of afs.bodies ?? []) texts.push(b.text)
    for (const t of afs.titles ?? []) heads.push(t.text)
    for (const d of afs.descriptions ?? []) descs.push(d.text)
    for (const l of afs.link_urls ?? []) links.push(l.website_url)
    for (const t of afs.call_to_action_types ?? []) ctas.push(t)
    for (const i of afs.images ?? []) hashes.push(i.hash)
    for (const v of afs.videos ?? []) { videos.push(v.video_id); pics.push(v.thumbnail_url) }
  }
  texts.push(c?.body); heads.push(c?.title); links.push(c?.link_url ?? c?.object_url); ctas.push(c?.call_to_action_type)
  hashes.push(c?.image_hash); videos.push(c?.video_id)
  const type = afs ? 'dynamic' : ld?.child_attachments?.length ? 'carousel' : vd || c?.video_id ? 'video'
    : c?.effective_object_story_id && !ld && !pd ? 'post' : 'image'
  return { type, texts: uniq(texts), heads: uniq(heads), descs: uniq(descs), links: uniq(links), ctas: uniq(ctas), hashes: uniq(hashes), videos: uniq(videos), pics: uniq(pics) }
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
  const { data: me } = await admin.from('workspace_members').select('role').eq('user_id', caller.id).maybeSingle()
  if (!me) return json({ error: 'Немає доступу до робочого простору' }, 403)

  const token = Deno.env.get('META_ACCESS_TOKEN')
  if (!token) return json({ error: 'Не налаштовано доступ до Meta: додайте секрет META_ACCESS_TOKEN у Supabase' }, 500)

  const { launch_id } = await req.json().catch(() => ({}))
  if (!Number.isInteger(launch_id)) return json({ error: 'Потрібен launch_id' }, 400)
  const { data: launch } = await admin.from('launches').select('id, adset_id').eq('id', launch_id).maybeSingle()
  if (!launch || !(await seesLaunch(jwt, launch_id))) return json({ error: 'Запуск не знайдено' }, 404)

  const adsetId = (launch.adset_id ?? '').trim()
  const resolved = /^\d{5,20}$/.test(adsetId) ? await accountsOf(admin, [adsetId], token) : null
  const account = resolved?.accOf.get(adsetId)
  const save = async (row: Record<string, unknown>) => {
    const { error } = await admin.from('launch_ads').upsert({ launch_id, adset_id: adsetId || null, synced_at: new Date().toISOString(), ...row })
    if (error) throw new Error(error.message)
  }
  if (!account) {
    const error = adsetId ? resolved?.unknown[0]?.error ?? 'Невідомий формат ID групи' : 'У запуску немає ID групи'
    await save({ error, adset: null, ads: [] })
    return json({ ok: false, error })
  }

  // Валюта кабінету — для бюджетів і ставок у налаштуваннях групи
  const { data: accRow } = await admin.from('ad_accounts').select('currency').eq('id', account).maybeSingle()
  const currency: string = accRow?.currency ?? 'USD'

  try {
    const [adset, ads, insights] = await Promise.all([
      get(adsetId, {
        fields: 'id,name,status,effective_status,daily_budget,lifetime_budget,budget_remaining,bid_strategy,bid_amount,billing_event,optimization_goal,destination_type,promoted_object,targeting,start_time,end_time,attribution_spec,created_time,updated_time,campaign{id,name,objective,status,effective_status,daily_budget,lifetime_budget,bid_strategy,buying_type}',
      }, token),
      getAll(`${adsetId}/ads`, { fields: AD_FIELDS, limit: '100' }, token),
      soft(getAll(`act_${account}/insights`, {
        level: 'ad', date_preset: 'maximum', limit: '200',
        fields: 'ad_id,spend,impressions,reach,frequency,inline_link_clicks,actions',
        filtering: JSON.stringify([{ field: 'adset.id', operator: 'IN', value: [adsetId] }]),
      }, token)),
    ])

    const parts = new Map<string, ReturnType<typeof creativeParts>>()
    for (const ad of ads) parts.set(ad.id, creativeParts(ad.creative))
    // Картинки за хешами і обкладинки відео — окремими запитами
    const allHashes = uniq([...parts.values()].flatMap(p => p.hashes))
    const allVideos = uniq([...parts.values()].flatMap(p => p.videos))
    const [imgs, vids] = await Promise.all([
      allHashes.length ? soft(getAll(`act_${account}/adimages`, { hashes: JSON.stringify(allHashes), fields: 'hash,url,width,height' }, token)) : null,
      allVideos.length ? soft(get('', { ids: allVideos.slice(0, 50).join(','), fields: 'picture,permalink_url,length,thumbnails{uri,is_preferred,width}' }, token)) : null,
    ])
    const imgUrl = new Map<string, string>((imgs ?? []).map((i: Any) => [i.hash, i.url]))
    const vidInfo = new Map<string, Any>(Object.entries(vids ?? {}))
    // Допис, з якого зроблено оголошення (якщо крео — наявний допис)
    const postIds = uniq(ads.filter(a => parts.get(a.id)?.type === 'post').map(a => a.creative?.effective_object_story_id))
    const posts = postIds.length ? await soft(get('', { ids: postIds.join(','), fields: 'message,full_picture,permalink_url' }, token)) : null

    const stat = new Map<string, Any>((insights ?? []).map((r: Any) => [r.ad_id, r]))
    const out = ads.map(ad => {
      const c = ad.creative ?? {}
      const p = parts.get(ad.id)!
      const post = posts?.[c.effective_object_story_id]
      const media: { url: string; kind: 'image' | 'video' }[] = []
      const add = (url: unknown, kind: 'image' | 'video') => { if (typeof url === 'string' && url && !media.some(m => m.url === url)) media.push({ url, kind }) }
      // Головне превʼю крео у великому розмірі (thumbnail_width 720) — першим
      add(c.thumbnail_url, p.videos.length && !p.hashes.length ? 'video' : 'image')
      for (const h of p.hashes) add(imgUrl.get(h), 'image')
      for (const v of p.videos) {
        const vi = vidInfo.get(v)
        const th = (vi?.thumbnails?.data ?? []) as Any[]
        add((th.find(t => t.is_preferred) ?? th.sort((a, b) => b.width - a.width)[0])?.uri ?? vi?.picture, 'video')
      }
      add(post?.full_picture, 'image')
      add(c.image_url, p.videos.length ? 'video' : 'image')
      for (const u of p.pics) add(u, p.videos.length ? 'video' : 'image')
      const s = stat.get(ad.id)
      const spend = s ? Math.round(num(s.spend) * 100) / 100 : 0
      const impressions = s ? num(s.impressions) : 0
      const clicks = s ? num(s.inline_link_clicks) : 0
      const review = Object.values(ad.ad_review_feedback?.global ?? {}).filter((x): x is string => typeof x === 'string')
      return {
        id: ad.id,
        name: ad.name,
        status: ad.status,
        effective_status: ad.effective_status,
        created_time: ad.created_time,
        updated_time: ad.updated_time,
        issues: uniq((ad.issues_info ?? []).map((i: Any) => i.error_summary ?? i.error_message)),
        review,
        preview_link: ad.preview_shareable_link ?? null,
        stats: s ? { spend, impressions, reach: num(s.reach), frequency: num(s.frequency), link_clicks: clicks, purchases: purchases(s.actions) } : null,
        creative: {
          id: c.id ?? null,
          name: c.name ?? null,
          type: p.type,
          texts: uniq([...p.texts, post?.message]),
          headlines: p.heads,
          descriptions: p.descs,
          links: p.links,
          url_tags: c.url_tags ?? null,
          ctas: p.ctas.map(x => CTA[x] ?? x.replace(/_/g, ' ').toLowerCase()),
          media: media.slice(0, 12),
          post_link: post?.permalink_url ?? (c.effective_object_story_id ? `https://www.facebook.com/${c.effective_object_story_id}` : null),
          instagram_link: c.instagram_permalink_url ?? null,
          // Покращення креативу (Advantage+ creative, інтерактивні формати тощо): сирі enroll_status, назви — на сайті
          features: c.degrees_of_freedom_spec?.creative_features_spec ?? null,
          formats: Array.isArray(c.asset_feed_spec?.ad_formats) ? c.asset_feed_spec.ad_formats : null,
          video_links: p.videos.map(v => vidInfo.get(v)?.permalink_url).filter(Boolean).map((u: string) => (u.startsWith('http') ? u : `https://www.facebook.com${u}`)),
        },
      }
    })
    // Спершу ті, що показуються, далі — за витратами
    const live = (s: string) => (s === 'ACTIVE' ? 0 : s === 'IN_PROCESS' || s === 'PENDING_REVIEW' || s === 'WITH_ISSUES' ? 1 : 2)
    out.sort((a, b) => live(a.effective_status) - live(b.effective_status) || (b.stats?.spend ?? 0) - (a.stats?.spend ?? 0))

    const adsetOut = {
      id: adset.id,
      name: adset.name,
      status: adset.status,
      effective_status: adset.effective_status,
      campaign: adset.campaign ? { id: adset.campaign.id, name: adset.campaign.name } : null,
      settings: settings(adset, currency),
      raw: adset,
    }
    await save({ adset: adsetOut, ads: out, error: null })
    return json({ ok: true, ads: out.length })
  } catch (e) {
    const msg = (e as Error).message
    if (e instanceof MetaError) {
      await save({ error: msg }).catch(() => {})
      return json({ ok: false, error: msg })
    }
    return json({ error: msg }, 500)
  }
})
