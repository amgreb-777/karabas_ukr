import { createClient } from '@supabase/supabase-js'

// Публічні (publishable) ключі — їх можна тримати у фронтенді, доступ до даних обмежує RLS.
const url = import.meta.env.VITE_SUPABASE_URL || 'https://yqiidftuekqjidscbfli.supabase.co'
const key = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_p4LeRnMRibBHzlijXgRe6Q_h4n5zq4E'

export const supabaseUrl = url

export const supabase = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
})
