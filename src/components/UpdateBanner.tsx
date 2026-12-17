import { useEffect, useState } from 'react'
import { Icon } from './Icon'

const CHECK_EVERY_MS = 5 * 60 * 1000

/** Номер збірки, яку зараз викладено на сайті (null — не вдалося дізнатися). */
async function deployedBuild(): Promise<string | null> {
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    const j = await res.json()
    return typeof j?.build === 'string' ? j.build : null
  } catch {
    return null
  }
}

/**
 * Плашка «Вийшла нова версія — Оновити». Вкладка, відкрита давно, працює на старому коді
 * (сайт сам себе не перезавантажує), тому раз на 5 хвилин і при поверненні у вкладку
 * звіряємо номер своєї збірки з викладеною.
 */
export default function UpdateBanner() {
  const [fresh, setFresh] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)

  useEffect(() => {
    if (__BUILD_ID__ === 'dev') return
    let busy = false
    const check = async () => {
      if (busy || document.visibilityState !== 'visible') return
      busy = true
      const b = await deployedBuild()
      busy = false
      if (b && b !== __BUILD_ID__) setFresh(b)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    const timer = window.setInterval(check, CHECK_EVERY_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    check()
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
    }
  }, [])

  if (!fresh || fresh === dismissed) return null
  return (
    <div className="update-banner" role="status" aria-live="polite">
      <Icon name="refresh" size={18} />
      <span className="update-text"><span className="update-full">Вийшла нова версія сайту</span><span className="update-short">Нова версія</span></span>
      <button className="btn primary small" onClick={() => window.location.reload()}>Оновити</button>
      <button className="btn ghost icon-only small" title="Пізніше" aria-label="Закрити, оновити пізніше" onClick={() => setDismissed(fresh)}>
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}
