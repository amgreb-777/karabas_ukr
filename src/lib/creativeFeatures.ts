// Покращення креативу оголошення Meta (degrees_of_freedom_spec.creative_features_spec): що увімкнено, а що ні.
//
// Meta повертає кожне покращення як { enroll_status: 'OPT_IN' | 'OPT_OUT' }. Відомі ключі розкладено за групами,
// як в Ads Manager. Невідомі (Meta часто додає нові) показуються в «Інших» під своєю назвою з API, щоб нічого не губилося.

type Group = 'setup' | 'advantage' | 'key' | 'interactive' | 'destination' | 'other'

export const GROUP_LABEL: Record<Group, string> = {
  setup: 'Налаштування креативу',
  advantage: 'Покращення креативу Advantage+',
  key: 'Ключові покращення',
  interactive: 'Інтерактивні формати',
  destination: 'Персоналізовані місця призначення',
  other: 'Інші покращення',
}

const KNOWN: Record<string, [Group, string]> = {
  // Налаштування креативу
  app_highlights: ['setup', 'Відомості з магазину застосунків'],
  site_extensions: ['setup', 'Посилання на сайт'],
  product_extensions: ['setup', 'Товари'],
  show_summary: ['setup', 'Зведення'],
  description_automation: ['setup', 'Опис з сайту'],
  // Покращення креативу Advantage+
  video_auto_crop: ['advantage', 'Покращення відео: обрізання'],
  video_filtering: ['advantage', 'Покращення відео: фільтри'],
  video_uncrop: ['advantage', 'Покращення відео: розширення кадру'],
  video_highlight: ['advantage', 'Покращення відео: найкращі моменти'],
  text_optimizations: ['advantage', 'Покращення тексту'],
  image_templates: ['advantage', 'Додавання відомостей у макет'],
  add_text_overlay: ['advantage', 'Накладання тексту'],
  media_type_automation: ['advantage', 'Адаптивний медіаконтент'],
  image_touchups: ['advantage', 'Ретуш зображення'],
  image_uncrop: ['advantage', 'Розширення зображення'],
  image_expansion: ['advantage', 'Розширення зображення'],
  image_brightness_and_contrast: ['advantage', 'Яскравість і контраст'],
  image_animation: ['advantage', 'Анімація зображення'],
  adapt_to_placement: ['advantage', 'Адаптація до місця розміщення'],
  music: ['advantage', 'Музика'],
  text_translation: ['advantage', 'Переклад тексту'],
  advantage_plus_creative: ['advantage', 'Advantage+ креатив (загальний перемикач)'],
  standard_enhancements: ['advantage', 'Стандартні покращення'],
  carousel_to_video: ['advantage', 'Карусель у відео'],
  multi_photo_to_video: ['advantage', 'Фото у відео'],
  ig_video_native_subtitle: ['advantage', 'Субтитри до відео'],
  // Ключові покращення
  inline_comment: ['key', 'Актуальні коментарі'],
  enhance_cta: ['key', 'Покращити заклик до дії'],
  video_effects: ['key', 'Додавання відеоефектів'],
  // Інтерактивні формати
  reveal_details_over_time: ['interactive', 'Поступове розкриття даних'],
  show_destination_blurbs: ['interactive', 'Показ акцентів'],
  profile_card: ['interactive', 'Картка профілю'],
  // Місця призначення
  local_store_extension: ['destination', 'Магазин'],
  dha_optimization: ['destination', 'Оптимізація місця призначення на сайті'],
  product_browsing: ['destination', 'Перегляд товарів'],
  // Інші
  ads_with_benefits: ['other', 'Реклама з перевагами (ads with benefits)'],
  pac_relaxation: ['other', 'Послаблення правил крео під місця розміщення (pac relaxation)'],
}

const FORMAT: Record<string, string> = {
  SINGLE_IMAGE: 'одне зображення', SINGLE_VIDEO: 'одне відео', CAROUSEL: 'кільцева галерея', COLLECTION: 'добірка',
  AUTOMATIC_FORMAT: 'автоматичний формат', CAROUSEL_IMAGE: 'кільцева галерея', CAROUSEL_VIDEO: 'кільцева галерея з відео',
}

export interface Feature { key: string; label: string; on: boolean }
export interface FeatureGroup { group: Group; label: string; items: Feature[] }

const human = (k: string) => k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())

/** Групи покращень креативу; [] — Meta не повернула налаштувань покращень. */
export function creativeFeatures(spec: unknown): FeatureGroup[] {
  if (!spec || typeof spec !== 'object') return []
  const by = new Map<Group, Feature[]>()
  const seen = new Map<string, Feature>()
  for (const [key, v] of Object.entries(spec as Record<string, unknown>)) {
    const st = String((v as { enroll_status?: unknown } | null)?.enroll_status ?? '')
    if (!st) continue
    const [group, label] = KNOWN[key] ?? ['other' as Group, human(key)]
    const on = /OPT_IN/.test(st) && !/OPT_OUT/.test(st)
    // Старий і новий ключ того самого покращення (image_uncrop / image_expansion): увімкнено, якщо ввімкнено будь-який
    const dup = seen.get(group + label)
    if (dup) { dup.on = dup.on || on; continue }
    const f: Feature = { key, label, on }
    seen.set(group + label, f)
    const list = by.get(group) ?? []
    list.push(f)
    by.set(group, list)
  }
  return (Object.keys(GROUP_LABEL) as Group[]).filter(g => by.has(g)).map(g => ({
    group: g,
    label: GROUP_LABEL[g],
    items: by.get(g)!.sort((a, b) => Number(b.on) - Number(a.on)),
  }))
}

export const formatLabel = (f: string) => FORMAT[f] ?? human(f.toLowerCase())
