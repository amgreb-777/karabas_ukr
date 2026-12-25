import { useEffect, useState } from 'react'

/** Вигляд інтерфейсу: «Неон» (темний, за замовчуванням) або світлий. */
export type Theme = 'neon' | 'light'
const KEY = 'look' // останній вибір у цьому браузері — для першого кадру до входу
const userKey = (uid: string) => `look:${uid}`
export const THEME_LABEL: Record<Theme, string> = { neon: 'темна «Неон»', light: 'світла' }
const BAR: Record<Theme, string> = { neon: '#401679', light: '#401679' }

function read(key: string): Theme | null {
  try {
    const v = localStorage.getItem(key)
    return v === 'neon' || v === 'light' ? v : null
  } catch {
    return null
  }
}
function write(key: string, v: Theme) {
  try { localStorage.setItem(key, v) } catch { /* ignore */ }
}

export function applyTheme(t: Theme) {
  const root = document.documentElement
  if (t === 'neon') { root.dataset.look = 'neon'; delete root.dataset.theme }
  else { delete root.dataset.look; root.dataset.theme = 'light' }
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => m.setAttribute('content', BAR[t]))
}

/** Вибір теми запам'ятовується окремо для кожного користувача (у цьому браузері); до входу — останній вибір. */
export function useTheme(userId?: string) {
  const [theme, setTheme] = useState<Theme>(() => read(KEY) ?? 'neon')

  // Після входу — тема саме цього користувача
  useEffect(() => {
    if (!userId) return
    const t = read(userKey(userId))
    if (t) { setTheme(t); write(KEY, t) }
  }, [userId])

  useEffect(() => { applyTheme(theme) }, [theme])

  const next: Theme = theme === 'neon' ? 'light' : 'neon'
  const cycle = () => {
    setTheme(next)
    write(KEY, next)
    if (userId) write(userKey(userId), next)
  }
  return { theme, next, cycle }
}
