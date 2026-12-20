// Місця розміщення (плейсменти) групи оголошень Meta з targeting: які платформи й місця увімкнені, а які виключені.
//
// Довідник повторює список «Місця розміщення» в Ads Manager: для Facebook + Instagram це 19 місць (11 + 8).
// Якщо в targeting немає publisher_platforms — група на Advantage+ (усі місця). Якщо платформа увімкнена,
// але її *_positions немає — увімкнені всі місця цієї платформи.

type Pos = [code: string, label: string]

export const PLATFORMS: { code: string; label: string; field: string; positions: Pos[]; always?: boolean }[] = [
  {
    code: 'facebook', label: 'Facebook', field: 'facebook_positions', always: true, positions: [
      ['feed', 'Стрічка'], ['profile_feed', 'Стрічка профілю'], ['right_hand_column', 'Права колонка'],
      ['marketplace', 'Marketplace'], ['biz_disco_feed', 'Огляд бізнесу'], ['story', 'Stories'],
      ['facebook_reels', 'Reels'], ['instream_video', 'In-stream відео'], ['facebook_reels_overlay', 'Реклама в Reels'],
      ['search', 'Результати пошуку'], ['notification', 'Сповіщення'],
    ],
  },
  {
    code: 'instagram', label: 'Instagram', field: 'instagram_positions', always: true, positions: [
      ['stream', 'Стрічка'], ['profile_feed', 'Стрічка профілю'], ['explore', 'Огляд'],
      ['explore_home', 'Головна «Огляду»'], ['story', 'Stories'], ['reels', 'Reels'],
      ['ig_search', 'Результати пошуку'], ['profile_reels', 'Reels у профілі'],
    ],
  },
  {
    code: 'audience_network', label: 'Audience Network', field: 'audience_network_positions', always: true, positions: [
      ['classic', 'Нативна, банерна й міжсторінкова'], ['rewarded_video', 'Відео з винагородою'],
    ],
  },
  { code: 'whatsapp', label: 'WhatsApp', field: 'whatsapp_positions', always: true, positions: [['status', 'Оновлення (статус)']] },
  { code: 'threads', label: 'Threads', field: 'threads_positions', always: true, positions: [['threads_stream', 'Стрічка']] },
  {
    code: 'messenger', label: 'Messenger', field: 'messenger_positions', positions: [
      ['messenger_home', 'Вхідні'], ['story', 'Stories'], ['sponsored_messages', 'Спонсоровані повідомлення'],
    ],
  },
]

const POS_EXTRA: Record<string, string> = { video_feeds: 'Відеострічки', instream_video: 'In-stream відео', instant_article: 'Миттєві статті' }

export interface PlatformPlacements {
  code: string
  label: string
  on: boolean
  included: string[]
  excluded: string[]
}

export interface Placements {
  advantage: boolean
  platforms: PlatformPlacements[]
  /** Усього місць на увімкнених платформах і скільки з них виключено. */
  total: number
  excludedCount: number
  devices: string
  os: string | null
  inventory: string | null
}

type T = Record<string, unknown>
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

const INVENTORY: Record<string, string> = {
  FACEBOOK_RELAXED: 'розширений', FACEBOOK_STANDARD: 'стандартний', FACEBOOK_RESTRICTIVE: 'обмежений',
  AN_RELAXED: 'розширений', AN_STANDARD: 'стандартний', AN_RESTRICTIVE: 'обмежений',
}

/** Плейсменти з сирих даних групи (adset.raw); null — у даних немає targeting. */
export function placementsOf(raw: unknown): Placements | null {
  const t = (raw as { targeting?: T } | null)?.targeting
  if (!t || typeof t !== 'object') return null
  const plats = arr(t.publisher_platforms)
  const advantage = plats.length === 0
  const platforms: PlatformPlacements[] = []
  for (const p of PLATFORMS) {
    const on = advantage || plats.includes(p.code)
    if (!on && !p.always) continue
    const chosen = arr(t[p.field])
    const all = !on ? [] : chosen.length ? chosen : p.positions.map(x => x[0])
    const label = (c: string) => p.positions.find(x => x[0] === c)?.[1] ?? POS_EXTRA[c] ?? c.replace(/_/g, ' ')
    const known = new Set(p.positions.map(x => x[0]))
    platforms.push({
      code: p.code,
      label: p.label,
      on,
      included: [...p.positions.filter(x => all.includes(x[0])).map(x => x[1]), ...all.filter(c => !known.has(c)).map(label)],
      excluded: on ? p.positions.filter(x => !all.includes(x[0])).map(x => x[1]) : [],
    })
  }
  const live = platforms.filter(p => p.on)
  const dev = arr(t.device_platforms)
  const devices = !dev.length || (dev.includes('mobile') && dev.includes('desktop')) ? 'усі (мобільні й комп’ютери)'
    : dev.map(d => (d === 'mobile' ? 'лише мобільні' : d === 'desktop' ? 'лише комп’ютери' : d)).join(', ')
  const os = arr(t.user_os)
  const inv = [...new Set(arr(t.brand_safety_content_filter_levels).map(x => INVENTORY[x]).filter(Boolean))]
  return {
    advantage,
    platforms,
    total: live.reduce((s, p) => s + p.included.length + p.excluded.length, 0),
    excludedCount: live.reduce((s, p) => s + p.excluded.length, 0),
    devices,
    os: os.length ? os.join(', ') : null,
    inventory: inv.length ? inv.join(' / ') : null,
  }
}
