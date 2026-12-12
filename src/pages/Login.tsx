import { useState } from 'react'
import { supabase } from '../supabase'
import { markLogin } from '../lib/activity'
import Logo from '../components/Logo'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    markLogin()
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password: password.trim() })
    if (error) setErr(error.message === 'Invalid login credentials' ? 'Невірний логін або пароль' : error.message)
    setBusy(false)
  }

  return (
    <div className="login-wrap">
      <form className="login card" onSubmit={submit}>
        <div className="brand big">
          <Logo />
          <div className="brand-text">
            <strong>Карабас</strong>
            <span>Робочий простір запусків РК</span>
          </div>
        </div>
        <h1>Вхід</h1>
        <label className="field">
          <span>Логін (email)</span>
          <input type="email" required autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Пароль</span>
          <input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
        </label>
        {err && <div className="notice err">{err}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Зачекайте…' : 'Увійти'}</button>
        <p className="hint">Доступ видає власник простору: ви отримаєте логін і тимчасовий пароль у запрошенні. Забули пароль — попросіть власника видати новий.</p>
      </form>
    </div>
  )
}
