// Мапа України: області (з Кримом і Севастополем), довідник міст і ручні уточнення назв.
import { PLACES, PROJ, REGIONS, VIEWBOX } from './uaData'
import { createMatcher, pathRings, type Region } from './match'
import type { GeoPack } from './pack'

/** Перейменовані міста, курорти й назви, яких немає в довіднику під сучасною назвою. */
const ALIASES: Record<string, string | [number, number]> = {
  'самар': 'Novomoskovsk',
  'володимир': 'Volodymyr-Volynskyi',
  'буковель': [48.3597, 24.4142],
  // У довіднику під цією назвою — село на Житомирщині; селище Ставище — у Київській області
  'ставище': [49.3906, 30.1919],
}

// Контури міст-регіонів у Natural Earth ширші за справжні межі — сусідні міста лишаються в області
const CITY_REGIONS: Record<string, { parent: string; cityKeys: string[] }> = {
  'UA-30': { parent: 'UA-32', cityKeys: ['київ', 'киев', 'kyiv', 'kiev'] },
  'UA-40': { parent: 'UA-43', cityKeys: ['севастополь', 'sevastopol'] },
}
const regions: Region[] = REGIONS.map(([id, name, d]) => ({ id, name, d, rings: pathRings(d), ...CITY_REGIONS[id] }))

export const UA_PACK: GeoPack = {
  id: 'ua',
  title: 'Україна',
  regionNoun: 'Область',
  regionsNoun: 'Області',
  viewBox: VIEWBOX,
  regions,
  match: createMatcher({ places: PLACES, regions, proj: PROJ, aliases: ALIASES }),
  credits: 'Кордони: Natural Earth · Міста: GeoNames (CC BY 4.0)',
}
