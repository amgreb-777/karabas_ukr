// Пошук у списку подій: кілька умов через кому («kyiv.karabas.com/…, Київ, 13.12»).
// Запуск показується, лише якщо підходить під КОЖНУ умову. Умова може бути посиланням на подію,
// датою події або будь-яким текстом (назва, місто, №, ID адсету, примітка…).
import { looksLikeUrl, urlMatches } from './urlSearch'

export type Term =
  | { kind: 'text'; text: string }
  | { kind: 'url'; text: string }
  | { kind: 'date'; text: string; day?: number; month: number; year?: number }

function fullYear(y: string): number {
  return y.length === 2 ? 2000 + Number(y) : Number(y)
}

/** Дата: 13.12, 13.12.2026, 13.12.26, 13/12, 2026-12-13; або місяць: 12.2026, 2026-12. */
export function parseDate(s: string): Term | null {
  let m = s.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/)
  if (m) {
    const day = Number(m[1]), month = Number(m[2])
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return { kind: 'date', text: s, day, month, year: m[3] ? fullYear(m[3]) : undefined }
    }
  }
  m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/)
  if (m) {
    const month = Number(m[2])
    if (month >= 1 && month <= 12) return { kind: 'date', text: s, year: Number(m[1]), month, day: m[3] ? Number(m[3]) : undefined }
  }
  m = s.match(/^(\d{1,2})[./](\d{4})$/)
  if (m) {
    const month = Number(m[1])
    if (month >= 1 && month <= 12) return { kind: 'date', text: s, month, year: Number(m[2]) }
  }
  return null
}

/** Розбиває рядок пошуку на умови через кому; порожні частини відкидаються. */
export function parseTerms(q: string): Term[] {
  return q.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).map(text =>
    looksLikeUrl(text) ? { kind: 'url', text } : parseDate(text) ?? { kind: 'text', text })
}

/** Чи підходить дата ISO (yyyy-mm-dd) під умову-дату. */
export function dateMatches(iso: string | null | undefined, t: Extract<Term, { kind: 'date' }>): boolean {
  if (!iso) return false
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return m === t.month && (t.day == null || d === t.day) && (t.year == null || y === t.year)
}

/**
 * Перевірка однієї умови. hay — увесь текст запуску в нижньому регістрі.
 * Дата порівнюється лише з датою події (щоб «5.12» не знаходило «25.12» у примітках),
 * посилання — лише з посиланням на подію: у брифах і примітках бувають посилання на інші
 * міста кампанії, і тоді пошук за однією подією знаходив би всю кампанію.
 */
export function termMatches(t: Term, hay: string, eventUrl: string | null | undefined, eventDate: string | null | undefined): boolean {
  if (t.kind === 'date') return dateMatches(eventDate, t)
  if (t.kind === 'url') return urlMatches(eventUrl, t.text)
  return hay.includes(t.text)
}
