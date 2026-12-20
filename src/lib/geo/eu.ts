// Мапа Європи: країни (Україна — з Кримом), довідник міст і назви міст різними мовами.
import { PLACES, PROJ, REGIONS, VIEWBOX } from './euData'
import { createMatcher, normCity, pathRings, type CityHit, type Region } from './match'
import type { GeoPack } from './pack'

/** Місцеві, українські й російські назви → назва в довіднику GeoNames (англійською) або [широта, довгота].
 *  Решту (Варшава / Warsaw, Вроцлав / Wrocław, Гамбург / Hamburg…) зводить транслітерація. */
const ALIASES: Record<string, string | [number, number]> = {
  // Польща
  warszawa: 'Warsaw', варшава: 'Warsaw', вроцлав: 'Wrocław', катовіце: 'Katowice', катовице: 'Katowice', люблін: 'Lublin', жешув: 'Rzeszów', krakow: 'Kraków', краків: 'Kraków', краков: 'Kraków', lodz: 'Łódź', лодзь: 'Łódź',
  познань: 'Poznań', гданськ: 'Gdańsk', гданьск: 'Gdańsk', щецин: 'Szczecin', 'бельсько-бяла': 'Bielsko-Biala',
  jasionka: [50.11, 22.019], 'нови сонч': 'Nowy Sącz',
  // Чехія, Словаччина, Угорщина
  praha: 'Prague', прага: 'Prague', 'halle saale': [51.482, 11.97], будапешт: 'Budapest', 'banska-bystrica': 'Banská Bystrica', 'banska bystrica': 'Banská Bystrica', bratyslava: 'Bratislava',
  // Австрія, Швейцарія, Німеччина
  wien: 'Vienna', wienna: 'Vienna', viden: 'Vienna', відень: 'Vienna', вена: 'Vienna',
  zurich: 'Zürich', цюрих: 'Zürich', geneve: 'Genève', geneva: 'Genève', женева: 'Genève', берн: 'Bern', лозанна: 'Lausanne',
  münchen: 'Munich', munchen: 'Munich', мюнхен: 'Munich', köln: 'Köln', koln: 'Köln', cologne: 'Köln', кельн: 'Köln',
  nürnberg: 'Nürnberg', nurnberg: 'Nürnberg', nuremberg: 'Nürnberg', нюрнберг: 'Nürnberg',
  frankfurt: 'Frankfurt am Main', франкфурт: 'Frankfurt am Main', 'esslingen am neckar': 'Esslingen',
  дюссельдорф: 'Düsseldorf', дрезден: 'Dresden', лейпциг: 'Leipzig', ганновер: 'Hanover', hannover: 'Hanover',
  // Бенілюкс, Скандинавія
  bruxelles: 'Brussels', brussel: 'Brussels', брюссель: 'Brussels', 'den haag': 'The Hague', hague: 'The Hague', гаага: 'The Hague',
  københavn: 'Copenhagen', kobenhavn: 'Copenhagen', копенгаген: 'Copenhagen', aarhus: 'Århus', орхус: 'Århus',
  люксембург: 'Luxembourg', амстердам: 'Amsterdam', роттердам: 'Rotterdam',
  // Південь і захід
  барселона: 'Barcelona', milano: 'Milan', милан: 'Milan', мілан: 'Milan', napoli: 'Naples', неаполь: 'Naples', roma: 'Rome', рим: 'Rome',
  lisboa: 'Lisbon', лісабон: 'Lisbon', лиссабон: 'Lisbon', париж: 'Paris', ніцца: 'Nice', ницца: 'Nice',
  лондон: 'London', дублін: 'Dublin', дублин: 'Dublin', мадрид: 'Madrid', валенсія: 'Valencia', валенсия: 'Valencia',
  chișinău: 'Chisinau', chisinau: 'Chisinau', кишинів: 'Chisinau', кишинев: 'Chisinau',
  // Україна: перейменовані й латиницею з іншою транслітерацією
  звягель: 'Novohrad-Volynskyi', gitomir: 'Zhytomyr', самар: 'Novomoskovsk', буковель: [48.3597, 24.4142],
  львов: 'Lviv', одесса: 'Odessa', одеса: 'Odessa', днепр: 'Dnipro',
}

/** Країна, тур чи кілька міст — не одне місто. */
const SKIP = /^(european tour|europe|європа|tour|tur|тур|germany|німеччина|швейцарія|італія|польща|франція|чехія|\d+ (міст|города))(?![a-zа-яіїєґ])/

const VENUE = /\b(arena|hal[al]|hall|teatr|theat|club|klub|cent|spodek|opera|scena|divadlo|bio|csk|grand|stadion|filharmon|kino|dom)/i

const regions: Region[] = REGIONS.map(([id, name, d]) => ({ id, name, d, rings: pathRings(d) }))
const base = createMatcher({ places: PLACES, regions, proj: PROJ, aliases: ALIASES, skip: SKIP })
const cache = new Map<string, CityHit | null>()

/** У європейській таблиці в полі міста часто ще час і зал:
 *  «19:00 Praha, Divadlo Broadway», «Wroclaw - Hala Orbita», «Gdynia / Polsat plus arena», «Bratislava↵Majestic Music Club». */
function match(raw: string | null | undefined): CityHit | null {
  if (!raw?.trim()) return null
  const key = normCity(raw)
  if (cache.has(key)) return cache.get(key)!
  let res: CityHit | null = null
  const line = raw.split(/\r?\n/)[0]
    .replace(/^\s*\d{1,2}[:.]\d{2}\s*/, '')
    // «Halle (Saale)» — уточнення назви, «Napoli (Italy)» — країна
    .replace(/\(([^)]*)\)/g, (_, inner: string) => (/^(saale|oder|main)$/i.test(inner.trim()) ? ' ' + inner : ' '))
    .replace(/\s+/g, ' ').trim()
  if (line && !/\+|&/.test(line) && !SKIP.test(normCity(line))) {
    const parts = line.split(/\s+[-–—]\s+|\s*[,;/]\s*/).map(s => s.trim()).filter(Boolean)
    // Зали й арени після назви міста не шукаємо серед міст
    const hits = parts.map((p, i) => (i > 0 && VENUE.test(p) ? null : base(p)))
    const first = hits[0]
    // Кілька різних міст через кому («Львів, Одеса») — це тур, а не місто з залом
    const others = hits.slice(1).filter((h): h is CityHit => !!h && h.key !== first?.key)
    res = first && !others.length ? first : null
  }
  cache.set(key, res)
  return res
}

export const EU_PACK: GeoPack = {
  id: 'eu',
  title: 'Європа',
  regionNoun: 'Країна',
  regionsNoun: 'Країни',
  viewBox: VIEWBOX,
  regions,
  match,
  credits: 'Кордони: Natural Earth · Міста: GeoNames (CC BY 4.0)',
}
