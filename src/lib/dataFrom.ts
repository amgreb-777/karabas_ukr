import { useEffect, useState } from 'react'
import { supabase } from '../supabase'

/** Межа даних робочого простору (workspace_config.data_from, «YYYY-MM-DD»): старіші запуски й витрати
 *  приховані для всіх правилами доступу бази, тож і вибір періодів на сайті починається з неї. '' — без межі. */
let cache: string | null = null
let pending: Promise<string> | null = null
const listeners = new Set<(v: string) => void>()

function load(): Promise<string> {
  if (cache !== null) return Promise.resolve(cache)
  pending ??= (async () => {
    const { data } = await supabase.from('workspace_config').select('value').eq('key', 'data_from').maybeSingle()
    const v = typeof data?.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.value) ? data.value : ''
    cache = v
    listeners.forEach(f => f(v))
    return v
  })().finally(() => { pending = null })
  return pending
}

export function useDataFrom(): string {
  const [v, setV] = useState(cache ?? '')
  useEffect(() => {
    listeners.add(setV)
    void load().then(setV)
    return () => { listeners.delete(setV) }
  }, [])
  return v
}
