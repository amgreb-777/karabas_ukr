import type { CityHit, Region } from './match'

/** Набір даних мапи: регіони (області чи країни) і пошук координат міста за назвою. */
export interface GeoPack {
  id: 'ua' | 'eu'
  title: string
  /** «Область» / «Країна» */
  regionNoun: string
  regionsNoun: string
  viewBox: [number, number, number, number]
  regions: Region[]
  match: (city: string | null | undefined) => CityHit | null
  credits: string
}

/** Мапа простору: Україна — для українського, Європа — для європейського (завантажується лише на сторінці мапи). */
export async function loadGeoPack(eu: boolean): Promise<GeoPack> {
  if (eu) return (await import('./eu')).EU_PACK
  return (await import('./ua')).UA_PACK
}
