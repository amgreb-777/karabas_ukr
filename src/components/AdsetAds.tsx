import { Fragment, useState } from 'react'
import type { AdItem, AdMedia, LaunchAds } from '../lib/launchCard'
import { fmtDateTime, fmtNum, fmtMoneyCents } from '../lib/format'
import { Icon } from './Icon'
import { placementsOf, type Placements } from '../lib/placements'
import { creativeFeatures, formatLabel } from '../lib/creativeFeatures'

const AD_STATUS: Record<string, [string, 'on' | 'off' | 'warn']> = {
  ACTIVE: ['активне', 'on'], IN_PROCESS: ['обробляється', 'on'], PENDING_REVIEW: ['на перевірці', 'on'],
  PAUSED: ['вимкнене', 'off'], ADSET_PAUSED: ['група на паузі', 'off'], CAMPAIGN_PAUSED: ['кампанія на паузі', 'off'],
  ARCHIVED: ['в архіві', 'off'], DELETED: ['видалене', 'off'], WITH_ISSUES: ['з помилками', 'warn'], DISAPPROVED: ['відхилене', 'warn'],
  PREAPPROVED: ['попередньо схвалене', 'on'], PENDING_BILLING_INFO: ['чекає оплати', 'warn'],
}
const TYPE: Record<AdItem['creative']['type'], string> = {
  image: 'зображення', video: 'відео', carousel: 'карусель', dynamic: 'динамічне крео (кілька варіантів)', post: 'наявний допис',
}
// Те, що сервер не переклав
const tidy = (v: string) => v.replace('frequently_in', 'часто бувають')

/** Місця розміщення групи: платформи й місця — увімкнені та виключені, як у Ads Manager. */
function PlacementsBlock({ p }: { p: Placements }) {
  const [open, setOpen] = useState(false)
  const live = p.platforms.filter(x => x.on)
  return (
    <section className="ad-settings pl-block" aria-label="Місця розміщення">
      <div className="pl-top">
        <div className="pl-title">
          Місця розміщення
          <span className="muted"> · {p.advantage ? 'Advantage+, усі місця' : p.excludedCount ? `виключено ${p.excludedCount} з ${p.total}` : `усі ${p.total} увімкнено`}</span>
        </div>
        <button type="button" className="btn small ad-more" aria-expanded={open} aria-controls="pl-details" onClick={() => setOpen(o => !o)}>
          {open ? 'Згорнути' : 'Подробиці'}<Icon name="arrowRight" size={13} className="ad-chev" />
        </button>
      </div>
      <div className="pl-plats" aria-label="Платформи">
        {p.platforms.map(x => (
          <span key={x.code} className={'pl-plat' + (x.on ? ' on' : '')}>
            <Icon name={x.on ? 'check' : 'close'} />{x.label}<span className="sr-only">{x.on ? ' — увімкнено' : ' — вимкнено'}</span>
          </span>
        ))}
      </div>
      {open && (
        <div id="pl-details" className="pl-details">
          {live.map(x => (
            <div key={x.code} className="pl-group">
              <div className="pl-head">{x.label} <span className="muted">· {x.included.length} з {x.included.length + x.excluded.length}</span></div>
              <ul className="pl-list">
                {x.included.map(n => <li key={'i' + n} className="on"><Icon name="check" />{n}</li>)}
                {x.excluded.map(n => <li key={'e' + n} className="off" title="Виключено"><Icon name="close" />{n}<span className="sr-only"> — виключено</span></li>)}
              </ul>
            </div>
          ))}
          <dl className="lc-dl">
            <dt>Пристрої</dt><dd>{p.devices}</dd>
            <dt>Операційні системи</dt><dd>{p.os ?? 'усі'}</dd>
            {p.inventory && <><dt>Фільтр інвентарю</dt><dd>{p.inventory}</dd></>}
          </dl>
        </div>
      )}
    </section>
  )
}

/** Покращення креативу групами, як в Ads Manager: зелена крапка — увімкнено, сіра — вимкнено. */
function Features({ c }: { c: AdItem['creative'] }) {
  if (c.features === undefined) return <p className="muted small">Натисніть «Оновити», щоб завантажити покращення креативу з Meta.</p>
  const groups = creativeFeatures(c.features)
  if (!groups.length) return <p className="muted small">Meta не повернула налаштувань покращень для цього креативу.</p>
  return (
    <div className="cf">
      {groups.map(g => (
        <div key={g.group} className="cf-group">
          <div className="cf-head">{g.label} <span className="muted">({g.items.filter(i => i.on).length}/{g.items.length})</span></div>
          <div className="cf-chips">
            {g.items.map(i => (
              <span key={i.key} className={'cf-chip' + (i.on ? ' on' : '')} title={`${i.on ? 'Увімкнено' : 'Вимкнено'} · ${i.key}`}>
                <i aria-hidden="true" />{i.label}<span className="sr-only">{i.on ? ' — увімкнено' : ' — вимкнено'}</span>
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function statusChip(st: string | null) {
  if (!st) return null
  const [label, tone] = AD_STATUS[st] ?? [st.toLowerCase(), 'off' as const]
  return <span className={'meta-st ' + tone}>{label}</span>
}

/** Довгий текст: перші рядки, решта — за кнопкою. */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 260 || text.split('\n').length > 5
  return (
    <div className="ad-text">
      <p className={long && !open ? 'clamped' : undefined}>{text}</p>
      {long && <button type="button" className="link-btn" onClick={() => setOpen(v => !v)}>{open ? 'згорнути' : 'показати повністю'}</button>}
    </div>
  )
}

function Media({ media, name }: { media: AdMedia[]; name: string }) {
  const [i, setI] = useState(0)
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const cur = media[i]
  if (!cur) return <div className="ad-media empty"><Icon name="eye" size={22} /><span>Без превʼю</span></div>
  return (
    <div className="ad-media">
      <a className="ad-main" href={cur.url} target="_blank" rel="noreferrer" title="Відкрити зображення в повному розмірі">
        {broken.has(cur.url)
          ? <span className="ad-broken">Посилання на картинку застаріло — оновіть дані з Meta</span>
          : <img src={cur.url} alt={`Крео: ${name}`} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(b => new Set(b).add(cur.url))} />}
        {cur.kind === 'video' && !broken.has(cur.url) && <span className="ad-play" aria-hidden><Icon name="play" size={18} /></span>}
      </a>
      {media.length > 1 && (
        <div className="ad-thumbs" role="group" aria-label="Варіанти крео">
          {media.map((m, k) => (
            <button key={m.url} type="button" className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Варіант ${k + 1}${m.kind === 'video' ? ' (відео)' : ''}`}>
              <img src={m.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
              {m.kind === 'video' && <span className="ad-play small" aria-hidden><Icon name="play" size={10} /></span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Rows({ label, items, render }: { label: string; items: string[]; render?: (s: string) => React.ReactNode }) {
  if (!items.length) return null
  return (
    <div className="ad-row">
      <span className="ad-label">{label}{items.length > 1 && <span className="muted"> · {items.length} варіанти</span>}</span>
      <div className="ad-vals">{items.map((x, k) => <div key={k}>{render ? render(x) : x}</div>)}</div>
    </div>
  )
}

type SetAdStatus = (adId: string, status: 'PAUSED' | 'ACTIVE') => Promise<string | null>

/** Кнопка біля статусу: вимкнути / увімкнути оголошення в Meta (за налаштованим статусом оголошення). */
function AdToggle({ ad, n, onSet }: { ad: AdItem; n: number; onSet: SetAdStatus }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const target: 'PAUSED' | 'ACTIVE' | null = ad.status === 'ACTIVE' ? 'PAUSED' : ad.status === 'PAUSED' ? 'ACTIVE' : null
  if (!target) return null
  const run = async () => {
    const ask = target === 'PAUSED'
      ? `Вимкнути оголошення ${n}${ad.name ? ` «${ad.name}»` : ''} у Meta? Воно перестане показуватися.`
      : `Увімкнути оголошення ${n}${ad.name ? ` «${ad.name}»` : ''} у Meta? Воно знову почне показуватися, якщо група й кампанія активні.`
    if (!confirm(ask)) return
    setBusy(true)
    setMsg(null)
    try {
      const now = await onSet(ad.id, target)
      setMsg({ ok: true, text: `${target === 'PAUSED' ? 'Вимкнено' : 'Увімкнено'} · Meta: ${(now && AD_STATUS[now]?.[0]) ?? now?.toLowerCase() ?? '—'}` })
    } catch (e) {
      setMsg({ ok: false, text: `Не вдалося: ${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className={'btn small ad-toggle' + (target === 'PAUSED' ? ' danger' : '')} onClick={run} disabled={busy}
        title={target === 'PAUSED' ? 'Зупинити покази цього оголошення в рекламному кабінеті Meta' : 'Відновити покази цього оголошення в рекламному кабінеті Meta'}>
        <Icon name={busy ? 'refresh' : target === 'PAUSED' ? 'pause' : 'play'} size={13} className={busy ? 'spin' : undefined} />
        {busy ? (target === 'PAUSED' ? 'Вимикаю…' : 'Вмикаю…') : target === 'PAUSED' ? 'Вимкнути' : 'Увімкнути'}
      </button>
      {msg && <span className={'small ad-toggle-msg' + (msg.ok ? ' muted' : ' err-text')} role="status">{msg.text}</span>}
    </>
  )
}

/** Мініатюра крео для згорнутого рядка. */
function Thumb({ media }: { media: AdMedia[] }) {
  const [broken, setBroken] = useState(false)
  const m = media[0]
  return (
    <span className="ad-thumb" aria-hidden>
      {m && !broken
        ? <img src={m.url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        : <Icon name="eye" size={16} />}
      {m?.kind === 'video' && !broken && <span className="ad-play small"><Icon name="play" size={10} /></span>}
    </span>
  )
}

function AdCard({ ad, n, best, open, onToggle, onSetStatus }: {
  ad: AdItem; n: number
  /** Найнижча ціна покупки серед оголошень групи */
  best: boolean
  /** Розгорнуто подробиці (стан тримає розділ — для кнопки «Розгорнути всі») */
  open: boolean
  onToggle: () => void
  onSetStatus?: SetAdStatus
}) {
  const c = ad.creative
  const s = ad.stats
  const ctr = s && s.impressions ? (s.link_clicks / s.impressions) * 100 : null
  const link = (u: string) => <a href={u} target="_blank" rel="noreferrer" className="ad-link">{u}</a>
  const bodyId = `ad-body-${ad.id}`
  return (
    <article className={'ad-card' + (open ? ' open' : '')}>
      <div className="ad-sum">
        <Thumb media={c.media} />
        <div className="ad-sum-title">
          <div className="ad-title">
            <b>Оголошення {n}</b>{statusChip(ad.effective_status)}
            {best && <span className="ad-best" title="Найнижча ціна покупки серед оголошень цієї групи">найдешевша покупка</span>}
            {onSetStatus && <AdToggle ad={ad} n={n} onSet={onSetStatus} />}
          </div>
          <div className="muted small ad-name" title={ad.name ?? ''}>{ad.name}</div>
        </div>
        <dl className="ad-kpis">
          <div><dt>Витрачено</dt><dd>{s ? fmtMoneyCents(s.spend) : '—'}</dd></div>
          <div><dt>Покупки</dt><dd>{s ? fmtNum(s.purchases) : '—'}</dd></div>
          <div><dt>Ціна покупки</dt><dd>{s && s.purchases > 0 ? fmtMoneyCents(s.spend / s.purchases) : '—'}</dd></div>
          <div><dt>CTR</dt><dd>{ctr !== null ? `${fmtNum(ctr, 2)}%` : '—'}</dd></div>
          <div><dt>Ціна кліку</dt><dd>{s && s.link_clicks > 0 ? fmtMoneyCents(s.spend / s.link_clicks) : '—'}</dd></div>
        </dl>
        <button type="button" className="btn small ad-more" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          {open ? 'Згорнути' : 'Подробиці'}<Icon name="arrowRight" size={13} className="ad-chev" />
        </button>
      </div>

      {(ad.issues.length > 0 || ad.review.length > 0) && (
        <div className="notice err small">{[...ad.issues, ...ad.review].join(' · ')}</div>
      )}

      {open && (
        <div className="ad-full" id={bodyId}>
          <Media media={c.media} name={ad.name ?? ''} />
          <div className="ad-body">
            {(ad.preview_link || c.post_link || c.instagram_link) && (
              <div className="ad-links">
                {ad.preview_link && <a className="btn small" href={ad.preview_link} target="_blank" rel="noreferrer"><Icon name="eye" size={14} />Превʼю</a>}
                {c.post_link && <a className="btn small" href={c.post_link} target="_blank" rel="noreferrer"><Icon name="external" size={14} />Допис</a>}
                {c.instagram_link && <a className="btn small" href={c.instagram_link} target="_blank" rel="noreferrer"><Icon name="external" size={14} />Instagram</a>}
              </div>
            )}

            {s && (
              <div className="ad-stats">
                <span><b>{fmtNum(s.impressions)}</b> показів</span>
                <span><b>{fmtNum(s.link_clicks)}</b> кліків</span>
                <span>охоплення <b>{fmtNum(s.reach)}</b></span>
                <span>частота <b>{fmtNum(s.frequency, 2)}</b></span>
                {s.impressions > 0 && <span>CPM <b>{fmtMoneyCents((s.spend / s.impressions) * 1000)}</b></span>}
              </div>
            )}

            <div className="ad-rows">
              <Rows label="Основний текст" items={c.texts} render={t => <LongText text={t} />} />
              <Rows label="Заголовок" items={c.headlines} />
              <Rows label="Опис" items={c.descriptions} />
              <Rows label="Посилання" items={c.links} render={link} />
              <Rows label="Кнопка" items={c.ctas} />
              {c.url_tags && <Rows label="UTM-мітки" items={[c.url_tags]} render={u => <code className="ad-code">{u}</code>} />}
              <Rows label="Відео" items={c.video_links} render={link} />
              {c.formats?.length ? <Rows label="Варіанти формату" items={[c.formats.map(formatLabel).join(', ')]} /> : null}
              <div className="ad-row">
                <span className="ad-label">Покращення</span>
                <div className="ad-vals"><Features c={c} /></div>
              </div>
              <div className="ad-row">
                <span className="ad-label">Крео</span>
                <div className="ad-vals"><div>{TYPE[c.type]}{c.name ? <span className="muted"> · {c.name}</span> : null}</div></div>
              </div>
              <div className="ad-row">
                <span className="ad-label">ID</span>
                <div className="ad-vals mono"><div>оголошення {ad.id}{c.id ? ` · крео ${c.id}` : ''}</div></div>
              </div>
              {(ad.created_time || ad.updated_time) && (
                <div className="ad-row">
                  <span className="ad-label">Дати</span>
                  <div className="ad-vals"><div>{ad.created_time ? `створено ${fmtDateTime(ad.created_time)}` : null}{ad.updated_time ? ` · змінено ${fmtDateTime(ad.updated_time)}` : ''}</div></div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </article>
  )
}

/** Розділ картки: налаштування групи оголошень і кожне оголошення з крео. */
const ADSET_STATUS: Record<string, [string, 'on' | 'off' | 'warn']> = {
  ACTIVE: ['активна', 'on'], IN_PROCESS: ['обробляється', 'on'], PENDING_REVIEW: ['на перевірці', 'on'], PREAPPROVED: ['попередньо схвалена', 'on'],
  PAUSED: ['вимкнена', 'off'], CAMPAIGN_PAUSED: ['кампанія на паузі', 'off'], ARCHIVED: ['в архіві', 'off'], DELETED: ['видалена', 'off'],
  WITH_ISSUES: ['з помилками', 'warn'], DISAPPROVED: ['відхилена', 'warn'], PENDING_BILLING_INFO: ['чекає оплати', 'warn'],
}

/** Перемикач групи в Meta: дія, яку зробить кнопка, і обробник (підтвердження — у картці запуску). */
export interface AdsetToggle { action: 'PAUSED' | 'ACTIVE'; busy: boolean; disabled?: boolean; onClick: () => void }

export default function AdsetAds({ data, syncing, error, hasAdset, onRefresh, onSetAdStatus, adsetStatus, adsetToggle }: {
  data: LaunchAds | null
  syncing: boolean
  error: string | null
  hasAdset: boolean
  onRefresh: () => void
  /** Статус групи в Meta (effective_status) */
  adsetStatus?: string | null
  /** Лише для власника й редакторів: вимкнути / увімкнути групу в Meta */
  adsetToggle?: AdsetToggle | null
  /** Лише для власника й редакторів: вимкнути / увімкнути оголошення в Meta */
  onSetAdStatus?: SetAdStatus
}) {
  const ads = data?.ads ?? []
  const live = ads.filter(a => a.effective_status === 'ACTIVE').length
  const set = data?.adset
  const placements = set ? placementsOf(set.raw) : null
  // Плейсменти й пристрої показує окремий блок
  const setRows = set ? set.settings.filter(([k]) => !placements || (k !== 'Плейсменти' && k !== 'Пристрої')) : []
  // Усі оголошення спершу згорнуті; кнопка в заголовку розгортає / згортає всі разом
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())
  const allOpen = ads.length > 0 && ads.every(a => openIds.has(a.id))
  const toggle = (id: string) => setOpenIds(prev => { const n = new Set(prev); if (!n.delete(id)) n.add(id); return n })
  // Найдешевша покупка — лише коли є з чим порівнювати (хоча б два оголошення з покупками)
  const priced = ads.filter(a => a.stats && a.stats.purchases > 0)
  // Результати всієї групи — сума за всі оголошення
  const tot = ads.reduce((t, a) => (a.stats ? { spend: t.spend + a.stats.spend, purchases: t.purchases + a.stats.purchases, impressions: t.impressions + a.stats.impressions, clicks: t.clicks + a.stats.link_clicks, n: t.n + 1 } : t),
    { spend: 0, purchases: 0, impressions: 0, clicks: 0, n: 0 })
  const [setOpen, setSetOpen] = useState(false)
  const gst = adsetStatus ?? set?.effective_status ?? null
  const [gLabel, gTone] = gst ? ADSET_STATUS[gst] ?? [gst.toLowerCase(), 'off' as const] : [null, 'off' as const]
  const bestId = priced.length > 1 ? priced.reduce((b, a) => (a.stats!.spend / a.stats!.purchases < b.stats!.spend / b.stats!.purchases ? a : b)).id : null
  return (
    <section className="card lc-section lc-ads">
      <div className="lc-sec-head">
        <div>
          <h2>Оголошення в групі{ads.length ? <span className="muted"> · {ads.length}{live ? `, активних ${live}` : ''}</span> : null}</h2>
          <p className="muted small">
            {syncing ? 'Завантажую з Meta…' : data ? `Дані Meta на ${fmtDateTime(data.synced_at)}` : hasAdset ? 'Ще не завантажено' : 'У запуску немає ID групи оголошень'}
            {set?.name && <> · група «{set.name}»</>}
          </p>
        </div>
        <div className="lc-sec-actions">
          {gLabel && <span className={'meta-st lc-gst ' + gTone} title="Статус групи оголошень у Meta">Група: {gLabel}</span>}
          {adsetToggle && (
            <button type="button" className={'btn lc-adset-btn' + (adsetToggle.action === 'PAUSED' ? ' danger' : '')} onClick={adsetToggle.onClick}
              disabled={adsetToggle.busy || adsetToggle.disabled}
              title={adsetToggle.action === 'PAUSED' ? 'Зупинити покази цієї групи оголошень у Meta' : 'Відновити покази цієї групи оголошень у Meta'}>
              <Icon name={adsetToggle.busy ? 'refresh' : adsetToggle.action === 'PAUSED' ? 'pause' : 'play'} size={15} className={adsetToggle.busy ? 'spin' : undefined} />
              {adsetToggle.busy ? (adsetToggle.action === 'PAUSED' ? 'Вимикаю…' : 'Вмикаю…') : adsetToggle.action === 'PAUSED' ? 'Вимкнути адсет' : 'Увімкнути адсет'}
            </button>
          )}
          {hasAdset && (
            <button className="btn" onClick={onRefresh} disabled={syncing} aria-label="Оновити оголошення з Meta">
              <Icon name="refresh" className={syncing ? 'spin' : undefined} /><span className="hide-sm">Оновити</span>
            </button>
          )}
        </div>
      </div>
      {(error || data?.error) && <div className="notice err">{error ?? data?.error}</div>}

      {set && (
        <section className="ad-settings pl-block" aria-label="Налаштування групи оголошень">
          <div className="gs-top">
            <div className="pl-title">Налаштування групи оголошень{tot.n > 0 && <span className="muted"> · результати за весь час</span>}</div>
            {tot.n > 0 && (
              <dl className="ad-kpis gs-kpis">
                <div><dt>Витрачено</dt><dd>{fmtMoneyCents(tot.spend)}</dd></div>
                <div><dt>Покупки</dt><dd>{fmtNum(tot.purchases)}</dd></div>
                <div><dt>Ціна покупки</dt><dd>{tot.purchases > 0 ? fmtMoneyCents(tot.spend / tot.purchases) : '—'}</dd></div>
                <div><dt>CTR</dt><dd>{tot.impressions > 0 ? `${fmtNum((tot.clicks / tot.impressions) * 100, 2)}%` : '—'}</dd></div>
                <div><dt>CPM</dt><dd>{tot.impressions > 0 ? fmtMoneyCents((tot.spend / tot.impressions) * 1000) : '—'}</dd></div>
                <div><dt>Ціна кліку</dt><dd>{tot.clicks > 0 ? fmtMoneyCents(tot.spend / tot.clicks) : '—'}</dd></div>
              </dl>
            )}
            {setRows.length > 0 && (
              <button type="button" className="btn small ad-more" aria-expanded={setOpen} aria-controls="gs-details" onClick={() => setSetOpen(o => !o)}>
                {setOpen ? 'Згорнути' : 'Подробиці'}<Icon name="arrowRight" size={13} className="ad-chev" />
              </button>
            )}
          </div>
          {setOpen && setRows.length > 0 && (
            <dl className="lc-dl" id="gs-details">
              {setRows.map(([k, v]) => (
                <Fragment key={k}><dt>{k}</dt><dd>{tidy(v)}</dd></Fragment>
              ))}
            </dl>
          )}
        </section>
      )}
      {placements && <PlacementsBlock p={placements} />}

      {ads.length > 1 && (
        <div className="ad-list-head">
          <span className="pl-title">Оголошення <span className="muted">· {ads.length}</span></span>
          <button type="button" className="btn small" aria-pressed={allOpen} onClick={() => setOpenIds(allOpen ? new Set() : new Set(ads.map(a => a.id)))}>
            {allOpen ? 'Згорнути всі' : 'Розгорнути всі'}
          </button>
        </div>
      )}
      {ads.length > 0
        ? <div className="ad-list">{ads.map((a, k) => <AdCard key={a.id} ad={a} n={k + 1} best={a.id === bestId} open={openIds.has(a.id)} onToggle={() => toggle(a.id)} onSetStatus={onSetAdStatus} />)}</div>
        : !syncing && data && !data.error && <p className="muted">У групі немає оголошень.</p>}
    </section>
  )
}
