import { useEffect, useRef, type ReactNode } from 'react'

/**
 * Рядок вкладок у шапці. Коли вкладки не вміщаються, він прокручується вбік
 * (колесом миші теж); затухання на краю показує, що там є ще вкладки,
 * а активна вкладка завжди прокручується в поле зору.
 */
export default function TabsNav({ active, children }: { active: string; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null)

  useEffect(() => {
    const el = nav.current
    if (!el) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      el.dataset.more = max <= 1 ? '' : el.scrollLeft <= 1 ? 'right' : el.scrollLeft >= max - 1 ? 'left' : 'both'
    }
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { ro.disconnect(); el.removeEventListener('scroll', update); el.removeEventListener('wheel', wheel) }
  }, [])

  useEffect(() => {
    const el = nav.current
    el?.querySelector<HTMLElement>('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'center' })
    el?.dispatchEvent(new Event('scroll'))
  }, [active])

  return <nav className="tabs" aria-label="Розділи" ref={nav}>{children}</nav>
}
