// Пошук координат міста за назвою з бази (українською, російською чи латиницею)
// у довіднику населених пунктів GeoNames (назви латиницею, різні транслітерації).

/** [назва, широта, довгота, населення, код регіону (країни), якщо відомий] */
export type Place = [name: string, lat: number, lng: number, pop: number, region?: string]
export interface Region {
  id: string
  name: string
  d: string
  rings: [number, number][][]
  /** Місто-регіон (м. Київ): інші населені пункти в його контурі належать області parent. */
  parent?: string
  /** Назви самого міста-регіону (нормалізовані). */
  cityKeys?: string[]
}
export interface Projection { k: number; c: number; lon0: number; lat0: number }

export interface CityHit { key: string; label: string; lat: number; lng: number; x: number; y: number; region: string | null }

const UK: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ё: 'e', ъ: '',
}

/** Кирилиця → латиниця (паспортна транслітерація), латиниця без діакритики. */
export function translit(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/ß/g, 'ss')
    .split('')
    .map(ch => UK[ch] ?? ch)
    .join('')
}

/** «Кістяк» назви: приголосні без голосних і апострофів, однакові для різних транслітерацій
 *  (Kryvyy Rih / Kryvyi Rih, Pervomaysk / Pervomaisk, Hadiach / Gadyach). */
export function skeleton(latin: string): string {
  return translit(latin)
    .replace(/shch/g, 's')
    .replace(/kh/g, 'h')
    .replace(/zh/g, 'z')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/ts|tz|cz|c/g, 'c')
    .replace(/g/g, 'h')
    .replace(/w/g, 'v')
    .replace(/[^a-z]/g, '')
    .replace(/[aeiouyj]/g, '')
    .replace(/(.)\1+/g, '$1')
}

/** Звичайна форма назви для ключа: нижній регістр, єдиний апостроф, без зайвих пробілів. */
export function normCity(s: string): string {
  const t = s.trim().toLowerCase().replace(/[’ʼ`´']/g, "'").replace(/\s+/g, ' ')
  // «Макарiв» з латинською i посеред кирилиці
  return /[а-яіїєґ]/.test(t) ? t.replace(/i/g, 'і') : t
}

/** Рядок схожий на кілька міст / тур / загальну рекламу, а не на одне місто. */
export function isMulti(raw: string): boolean {
  const s = normCity(raw)
  if (/^(україна|ukraine|тур|tour|каталог|catalog|europe|європа|всі міста|online|онлайн)(?![a-zа-яіїєґ'])/.test(s)) return true
  const noHint = s.replace(/\([^)]*\)/g, '').replace(/,\s*[^,]*обл[^,]*$/, '')
  return /[,;:–]| - |\//.test(noHint)
}

/** Парсер шляху SVG з M/L/Z у кільця точок (для перевірки «точка в області»). */
export function pathRings(d: string): [number, number][][] {
  const rings: [number, number][][] = []
  for (const part of d.split('M').filter(Boolean)) {
    rings.push(part.replace(/Z/g, '').split('L').map(p => p.trim().split(/\s+/).map(Number) as [number, number]))
  }
  return rings
}

function inRings(x: number, y: number, rings: [number, number][][]): boolean {
  let inside = false
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j]
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

const bboxArea = (r: Region) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const ring of r.rings) for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  return (x1 - x0) * (y1 - y0)
}

/** Регіон, у якому лежить точка; менші регіони (міста Київ, Севастополь) перевіряються першими. */
/** Найближчий регіон для точки на узбережжі, що випала за спрощений контур. */
function nearestRegion(x: number, y: number, regions: Region[], max = 8): string | null {
  let best: string | null = null, bd = max * max
  for (const r of regions) for (const ring of r.rings) for (const [px, py] of ring) {
    const d = (px - x) ** 2 + (py - y) ** 2
    if (d < bd) { bd = d; best = r.id }
  }
  return best
}

export function regionAt(x: number, y: number, regions: Region[]): string | null {
  for (const r of regions) if (inRings(x, y, r.rings)) return r.id
  return null
}

/** Регіони в порядку перевірки: від найменшого. */
export function sortRegions(regions: Region[]): Region[] {
  return [...regions].sort((a, b) => bboxArea(a) - bboxArea(b))
}

/** Ключ для порівняння написань: транслітерація без апострофів і з однаковими i/y/j. */
function loose(s: string): string {
  return translit(s)
    .replace(/kh/g, 'h').replace(/g/g, 'h')
    .replace(/[yj]/g, 'i').replace(/ie/g, 'e').replace(/ia/g, 'a').replace(/iu/g, 'u')
    .replace(/[^a-z]/g, '')
    // Mykolayiv / Mykolaiv, Kryvyy / Kryvyi
    .replace(/(.)\1+/g, '$1')
}

function lev(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const t = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = t
    }
  }
  return row[b.length]
}

export interface MatcherOptions {
  places: Place[]
  regions: Region[]
  proj: Projection
  /** Вручну: нормалізована назва з бази → назва в довіднику (латиницею) або [широта, довгота]. */
  aliases?: Record<string, string | [number, number]>
  /** Назви, що не є містами (країна, тур…). */
  skip?: RegExp
}

export function createMatcher(o: MatcherOptions) {
  const ordered = sortRegions(o.regions)
  const index = new Map<string, Place[]>()
  for (const p of o.places) {
    const k = skeleton(p[0])
    if (!k) continue
    const list = index.get(k)
    if (list) list.push(p)
    else index.set(k, [p])
  }
  const project = (lat: number, lng: number): [number, number] => [(lng - o.proj.lon0) * o.proj.c * o.proj.k, (o.proj.lat0 - lat) * o.proj.k]
  const cache = new Map<string, CityHit | null>()

  const regionByHint = (hint: string): Region | undefined => {
    const h = normCity(hint).replace(/област[ьі]|обл\.?|region|voivodeship/g, '').trim()
    if (!h) return undefined
    const stem = h.slice(0, Math.max(4, h.length - 3))
    return o.regions.find(r => normCity(r.name).startsWith(stem) || skeleton(r.name) === skeleton(h))
  }

  return function match(raw: string | null | undefined): CityHit | null {
    if (!raw?.trim()) return null
    const key = normCity(raw)
    if (cache.has(key)) return cache.get(key)!
    let res: CityHit | null = null
    if (!(o.skip?.test(key)) && !isMulti(raw)) {
      // «Зіньків, Полтавська обл.», «Лебедин (Сумська обл.)», «Ватутіне (Багачеве)»
      let name = raw
      let hint = ''
      const paren = raw.match(/\(([^)]*)\)/)
      if (paren) { name = raw.replace(paren[0], ''); if (/обл|region/i.test(paren[1])) hint = paren[1] }
      const comma = name.match(/,(.*)$/)
      if (comma) { hint = comma[1]; name = name.slice(0, comma.index) }
      const label = name.trim().replace(/\s+/g, ' ')
      const region = hint ? regionByHint(hint) : undefined
      const alias = o.aliases?.[normCity(label)]
      let lat: number | null = null, lng: number | null = null
      let known: string | undefined
      if (Array.isArray(alias)) [lat, lng] = alias
      else {
        const want = alias ?? label
        let cands = index.get(skeleton(want)) ?? []
        // Однаковий «кістяк» мають різні міста (Брусилів / Борислав) — лишаємо найближчі за написанням
        if (cands.length) {
          const lw = loose(want)
          const scored = cands.map(p => [p, lev(lw, loose(p[0]))] as const)
          const min = Math.min(...scored.map(x => x[1]))
          cands = min <= Math.max(1, Math.round(lw.length * 0.25)) ? scored.filter(x => x[1] === min).map(x => x[0]) : []
        }
        if (region && cands.length > 1) {
          const inside = cands.filter(p => { const [x, y] = project(p[1], p[2]); return inRings(x, y, region.rings) })
          if (inside.length) cands = inside
        }
        const best = cands.reduce<Place | null>((b, p) => (!b || p[3] > b[3] ? p : b), null)
        if (best) { [lat, lng] = [best[1], best[2]]; known = best[4] }
      }
      if (lat != null && lng != null) {
        const [x, y] = project(lat, lng)
        // «КРИВИЙ РІГ», «milano» → «Кривий Ріг», «Milano»
        const cap = label === label.toUpperCase() || label === label.toLowerCase()
          ? label.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())
          : label.charAt(0).toUpperCase() + label.slice(1)
        let reg = known && o.regions.some(q => q.id === known) ? known : regionAt(x, y, ordered) ?? nearestRegion(x, y, o.regions)
        const r = reg ? o.regions.find(q => q.id === reg) : undefined
        if (r?.parent && !r.cityKeys?.includes(normCity(label))) reg = r.parent
        res = { key: `${lat.toFixed(2)},${lng.toFixed(2)}`, label: cap, lat, lng, x, y, region: reg }
      }
    }
    cache.set(key, res)
    return res
  }
}
