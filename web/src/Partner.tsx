import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, plain, rs, say } from './api.ts'
import { Photo } from './food.tsx'
import { GoogleButton } from './Google.tsx'
import { Kitchen } from './Kitchen.tsx'
import { CITIES, locate } from './place.ts'
import { stepName } from './Ticket.tsx'

interface Order { order_id: string; from: { name: string; km: number } | null; customer: string; status: string; minutes_left: number; total: number; placed_at: string; rider_id: string | null; rider: string | null; real: boolean; taken_at: string | null; picked_up_at: string | null; pickup_code: string | null; to: { address: string | null; map: string | null } | null; log: { at: string; event: string; by: string }[]; items: { name: string; quantity: number }[]; complaints: { complaint_id: string; issue: string }[] }
interface Board { me: { name: string; role: 'manager' | 'rider' }; restaurant: { name: string } | null; city: string; riders: { id: string; name: string }[]; invite: string | null; nearby_km: number; orders: Order[] }
interface Metrics { orders: number; today: number; sales: number; cancelled: number; average_order: number; customers: number; restaurants: number; riders: number; groups: number; by_code: number; wait_seconds: number | null; ride_seconds: number | null; wrong_codes: number; rating: { average: number | null; n: number }
  stages: { status: string; n: number }[]; top: { name: string; city: string; orders: number; sales: number }[]; issues: { issue: string; n: number }[] }
type Mode = 'login' | 'restaurant' | 'rider'
const EVENT: Record<string, string> = { placed: 'Order placed', taken: 'Rider took it', assigned: 'Rider chosen by manager', given_back: 'Rider gave it back', picked_up: 'Picked up, code checked', delivered: 'Delivered, code checked', wrong_pickup_code: 'Wrong pickup code', wrong_delivery_code: 'Wrong delivery code', cancelled: 'Cancelled', left_unfinished: 'Left unfinished, closed by the simulator', review_answered: 'Review answered' }
const time = (iso: string, second?: '2-digit') => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second })
const TITLE = { login: 'Log in', restaurant: 'Register a restaurant', rider: 'Register as a rider' }

/** The restaurant and rider side, at /?partner. Separate accounts from customers. */
export function Partner() {
  const [board, setBoard] = useState<Board | { admin: Metrics } | null>(), [error, setError] = useState(''), [lost, setLost] = useState('')
  const load = useCallback(() => api<Board | { admin: Metrics }>('GET', '/api/partner').then(b => { setBoard(b); setLost('') }, e => { if (e instanceof ApiError && e.code === 'unauthorized') setBoard(null); else setLost(say(e)) }), [])
  useEffect(() => { void load() }, [load])
  const inside = !!board
  useEffect(() => { if (!inside) return; const t = setInterval(load, 2000); return () => clearInterval(t) }, [inside, load])
  if (board === undefined) return lost ? <main className="friend"><p className="err">{lost}</p></main> : null
  if (!board) return <Door done={load} />
  const act = (job: Promise<unknown>) => { setError(''); job.then(load, e => { setError(say(e)); void load() }) }, logOut = <button className="link" onClick={() => act(api('POST', '/api/partner/logout', {}))}>Log out</button>
  if ('admin' in board) return <Admin m={board.admin} logOut={logOut} error={error || lost} />
  const manager = board.me.role === 'manager', pool = manager ? [] : board.orders.filter(o => !o.rider_id), live = board.orders.filter(o => !pool.includes(o) && !['DELIVERED', 'CANCELLED'].includes(o.status)), past = board.orders.filter(o => !live.includes(o) && !pool.includes(o))
  const step = (o: Order, action: string, body = {}) => act(api('POST', `/api/partner/orders/${o.order_id}/${action}`, body))
  const list = (orders: Order[], done = false) => <ul className={done ? 'jobs done' : 'jobs'}>{orders.map(o => <li key={o.order_id}>
    <div><h3>{stepName(o.status)}{o.minutes_left ? `, ${o.minutes_left} min left` : ''}</h3>{o.from && <p>Pick up at <b>{o.from.name}</b>, {o.from.km} km from {board.restaurant?.name ?? 'your area'}</p>}<p>{o.items.map(i => `${i.quantity} × ${plain(i.name)}`).join(', ')}</p>
      <small>{o.customer}, {rs(o.total)}, order {o.order_id}, {time(o.placed_at)}</small>
      {o.complaints.map(c => <p className="err" key={c.complaint_id}>Complaint {c.complaint_id}: {c.issue.replace(/_/g, ' ')}</p>)}
      {o.pickup_code && live.includes(o) && <p>Pickup code for {o.rider}: <b className="code">{o.pickup_code}</b></p>}
      {o.to && (o.to.address ? <p>Deliver to <b>{o.to.address}</b><br /><a href={o.to.map!} target="_blank" rel="noopener noreferrer">Open in Google Maps</a></p> : <p className="usage">Address hidden, because this demo login is public. Ask the customer where to go.</p>)}
      {!!o.log.length && <details className="trace"><summary>Full log</summary><ol>{o.log.map((l, i) => <li key={i}>{time(l.at, '2-digit')}, {EVENT[l.event] ?? l.event}, by {l.by}</li>)}</ol></details>}</div>
    {!manager && pool.includes(o) && <button className="btn main" onClick={() => step(o, 'take')}>Take delivery</button>}
    {!manager && live.includes(o) && <form key={o.picked_up_at ?? 'pickup'} onSubmit={e => { e.preventDefault(); const f = e.currentTarget; step(o, o.picked_up_at ? 'deliver' : 'pickup', { code: new FormData(f).get('code') }); f.reset() }}>
      <label className="field">{o.picked_up_at ? 'Code from the customer' : 'Code from the restaurant'}<input name="code" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" /></label>
      <button className="btn main">{o.picked_up_at ? 'Delivered' : 'Picked up'}</button>{!o.picked_up_at && <button className="link" type="button" onClick={() => step(o, 'release')}>Give it back</button>}
      {!o.picked_up_at && <p className="usage">Pick it up within 15 minutes, or the simulator delivers it.</p>}
      {o.picked_up_at ? <Sharing order={o.order_id} customer={o.customer} /> : <p className="usage">After pickup, {o.customer} can see your location until you hand over the food.</p>}</form>}
    {manager && (live.includes(o) && o.real && !o.picked_up_at && o.status !== 'OUT_FOR_DELIVERY' ? <label className="field">Rider<select value={o.rider_id ?? ''} disabled={!board.riders.length && !o.rider_id} onChange={e => step(o, 'rider', { rider_id: e.target.value })}>
      <option value="" disabled>{board.riders.length ? 'Choose' : 'No riders yet'}</option>{o.rider_id && !board.riders.some(r => r.id === o.rider_id) && <option value={o.rider_id}>{o.rider}, from nearby</option>}{board.riders.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label> : o.rider && <p>Rider: {o.rider}</p>)}</li>)}</ul>
  return <main className="friend partner"><h1>{board.restaurant?.name ?? 'Deliveries near you'}</h1><p>{board.me.name}, {manager ? 'manager' : 'rider'}, {board.city}. {logOut}</p>
    {(error || lost) && <p className="err" role="alert">{error || lost}</p>}
    {!manager && <><h2>Waiting for a rider</h2><p>From {board.restaurant ? `${board.restaurant.name} and restaurants within ${board.nearby_km} km` : `restaurants within ${board.nearby_km} km of your area`}. The first rider to take one gets it.</p>
      {!board.restaurant && <Move act={act} />}{pool.length ? list(pool) : <p>No requests right now. New ones appear here by themselves.</p>}</>}
    <h2>{manager ? 'Orders now' : 'Your deliveries'}</h2>{live.length ? list(live) : <p>{manager ? 'No orders right now. New ones appear here by themselves.' : board.restaurant ? 'Nothing yet. Take a request above, or your manager can give you one.' : 'Nothing yet. Take a request above.'}</p>}
    {manager && <><h2>Your riders</h2><p>{board.riders.length ? board.riders.map(r => r.name).join(', ') + '.' : 'None yet.'} Other riders within {board.nearby_km} km can also take your orders.</p><p>To have a rider of your own, whom you can choose for an order, give them this code. They add it when they register at {location.host}/?partner.</p><code className="token">{board.invite}</code></>}
    {manager && <><h2>Menu, offer and reviews</h2><Kitchen /></>}
    {!!past.length && <><h2>Finished</h2>{list(past, true)}</>}
    <p className="fine">An order that no rider takes is delivered by the simulator. {manager ? 'Customers’ addresses are never shown here.' : 'You see a customer’s address only while you carry their food.'}</p></main>
}

/** A rider who works alone sees orders near their area, which they can move to where they are. */
function Move({ act }: { act: (job: Promise<unknown>) => void }) {
  const [busy, setBusy] = useState(false)
  return <p><button className="link" type="button" disabled={busy} onClick={() => { setBusy(true); act(locate().then(p => api('PUT', '/api/partner/area', { city: p.city, lat: p.lat, lng: p.lng })).finally(() => setBusy(false))) }}>{busy ? 'Finding you' : 'Move my area to where I am now'}</button></p>
}

/** The area a new rider works in: a city, or the exact place if they share it. */
function Area() {
  const [city, setCity] = useState('Bengaluru'), [spot, setSpot] = useState<{ lat: number; lng: number }>(), [busy, setBusy] = useState(false), [said, setSaid] = useState<{ text: string; bad?: boolean }>({ text: 'Without your location, your area is the city centre.' })
  const find = () => { setBusy(true); locate().then(p => { setCity(p.city); setSpot(p); setSaid({ text: `Your area is around ${p.address || p.city}.` }) }, e => setSaid({ text: say(e), bad: true })).finally(() => setBusy(false)) }
  return <><label className="field">City you deliver in<select name="city" value={city} onChange={e => { setCity(e.target.value); setSpot(undefined); setSaid({ text: 'Your area is the city centre.' }) }}>{Object.keys(CITIES).map(c => <option key={c}>{c}</option>)}</select></label>
    <button className="btn" type="button" style={{ marginTop: 14 }} disabled={busy} onClick={find}>{busy ? 'Finding you' : 'Use my location'}</button><p className={said.bad ? 'err' : 'usage'} style={{ margin: '10px 0' }} role="status">{said.text}</p>
    {spot && <><input type="hidden" name="lat" value={spot.lat} /><input type="hidden" name="lng" value={spot.lng} /></>}</>
}

/** Sends this phone's position while the rider carries an order. The browser asks the rider first. */
function Sharing({ order, customer }: { order: string; customer: string }) {
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>({ text: 'Finding your location' })
  useEffect(() => {
    if (!navigator.geolocation) return setSaid({ text: `This browser cannot share a location, so ${customer} sees an estimate.`, bad: true })
    let last: { lat: number; lng: number } | undefined, fresh = false, sentAt = 0, sending = false, over = false, lock: { release: () => Promise<void> } | undefined
    const watch = navigator.geolocation.watchPosition(p => { last = { lat: p.coords.latitude, lng: p.coords.longitude }; fresh = true; void send() },
      e => { if (e.code === 1) { last = undefined; setSaid({ text: `Location is off, so ${customer} sees an estimate. Allow it for this site in your browser to share it.`, bad: true }) } }, { enableHighAccuracy: true, maximumAge: 5000 })
    // At most every 3 seconds while moving. Standing still, every 15, so the customer knows the phone is still there
    const send = async () => {
      if (!last || sending || over || Date.now() - sentAt < (fresh ? 3000 : 15_000)) return
      sending = true; fresh = false; sentAt = Date.now()
      try { await api('POST', `/api/partner/orders/${order}/position`, last); if (!over) setSaid({ text: `${customer} can see where you are until you hand over the food. Keep this page open.` }) }
      catch (e) { if (!over) setSaid({ text: say(e), bad: true }) } finally { sending = false }
    }
    const beat = setInterval(send, 1000)
    // A sleeping screen stops the location, so ask the phone to stay awake
    const awake = () => { if (!document.hidden) (navigator as any).wakeLock?.request('screen').then((l: typeof lock) => { if (over) void l?.release(); else lock = l }, () => {}) }
    awake(); document.addEventListener('visibilitychange', awake)
    return () => { over = true; navigator.geolocation.clearWatch(watch); clearInterval(beat); document.removeEventListener('visibilitychange', awake); void lock?.release().catch(() => {}) }
  }, [order, customer])
  return <p className={said.bad ? 'err' : 'usage'} role="status">{said.text}</p>
}

/** Every number on one page, refreshed as orders come in. */
function Admin({ m, logOut, error }: { m: Metrics; logOut: ReactNode; error: string }) {
  const stage = (s: string) => m.stages.find(x => x.status === s)?.n ?? 0, most = Math.max(1, ...m.stages.map(s => s.n))
  const facts: [string, string | number][] = [['Orders', m.orders], ['Last 24 hours', m.today], ['Sales', rs(m.sales)], ['Average order', rs(m.average_order)], ['Customers', m.customers], ['Rating', m.rating.n ? `${m.rating.average} of 5` : 'None yet'], ['Restaurants', m.restaurants], ['Riders', m.riders], ['Group orders', m.groups], ['Code deliveries', m.by_code], ['Wait for a rider', m.wait_seconds === null ? 'None yet' : `${m.wait_seconds} s`], ['Time on the road', m.ride_seconds === null ? 'None yet' : `${m.ride_seconds} s`], ['Wrong codes', m.wrong_codes]]
  return <main className="friend partner"><h1>All of Twiggy</h1><p>Updates by itself. Totals only, no customer details. {logOut}</p>{error && <p className="err" role="alert">{error}</p>}
    <dl className="facts9">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <h2>Where orders are</h2><ul className="bars">{['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].map(s => <li key={s}><span>{stepName(s)}</span><i style={{ width: `${(stage(s) / most) * 100}%` }} /><b>{stage(s)}</b></li>)}</ul>
    <h2>Busiest restaurants</h2>{m.top.length ? <ul className="menu">{m.top.map(t => <li key={t.name + t.city}><div><b>{t.name}</b><small>{t.city}</small></div><span>{t.orders} order{t.orders === 1 ? '' : 's'}</span><strong>{rs(t.sales)}</strong></li>)}</ul> : <p>No orders yet.</p>}
    <h2>Complaints</h2>{m.issues.length ? <ul className="menu">{m.issues.map(i => <li key={i.issue}><div><b>{i.issue.replace(/_/g, ' ')}</b></div><strong>{i.n}</strong></li>)}</ul> : <p>None.</p>}</main>
}

function Door({ done }: { done: () => void }) {
  const [mode, setMode] = useState<Mode>('login'), [error, setError] = useState(''), [busy, setBusy] = useState(false), [q, setQ] = useState(''), [places, setPlaces] = useState<{ restaurant_id: string; name: string; city: string }[]>([])
  useEffect(() => {
    if (mode !== 'restaurant') return
    const t = setTimeout(() => api<{ restaurants: typeof places }>('GET', `/api/partner/restaurants?q=${encodeURIComponent(q)}`).then(r => setPlaces(r.restaurants), e => setError(say(e))), 250)
    return () => clearTimeout(t)
  }, [mode, q])
  const form = useRef<HTMLFormElement>(null)
  const withGoogle = async (credential: string) => {
    setError('')
    const f = Object.fromEntries([...new FormData(form.current!)].filter(([k, v]) => v && ['name', 'restaurant_id', 'code', 'city', 'lat', 'lng'].includes(k)))
    try { await api('POST', '/api/partner/google', { credential, ...f }); done() } catch (e) { setError(say(e)) }
  }
  const submit = async (form: HTMLFormElement) => {
    setBusy(true); setError('')
    try { await api('POST', `/api/partner/${mode}`, Object.fromEntries(new FormData(form))); done() } catch (e) { setError(say(e)); setBusy(false) }
  }
  return <main className="gate"><div className="shot"><Photo art="hero" /></div><div className="pitch"><h1>For restaurants and riders.</h1><p>See orders as customers place them, and send them out.</p></div>
    <form key={mode} ref={form} onSubmit={e => { e.preventDefault(); void submit(e.currentTarget) }}><h2>{TITLE[mode]}</h2>
      {mode === 'restaurant' && <><label className="field">Find your restaurant<input value={q} onChange={e => setQ(e.target.value)} placeholder="Name or city" /></label>
        <label className="field">Restaurant<select name="restaurant_id" required>{places.map(p => <option key={p.restaurant_id} value={p.restaurant_id}>{p.name}, {p.city}</option>)}</select></label></>}
      {mode === 'rider' && <><Area /><details className="trace"><summary>I work for one restaurant</summary><label className="field">Code from your manager<input name="code" maxLength={40} autoComplete="off" /></label></details></>}
      {mode !== 'login' && <label className="field">Your name<input name="name" required maxLength={60} autoComplete="name" /></label>}
      <GoogleButton done={c => void withGoogle(c)} />
      <label className="field">Email<input name="email" type="email" required autoComplete="email" /></label>
      <label className="field">Password<input name="password" type="password" required minLength={mode === 'login' ? 1 : 8} placeholder={mode === 'login' ? '' : 'At least 8 characters'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
      {error && <p className="err" role="alert">{error}</p>}<button className="btn main" disabled={busy}>{mode === 'login' ? 'Log in' : 'Register'}</button>
      {(Object.keys(TITLE) as Mode[]).filter(m => m !== mode).map(m => <button key={m} className="link" type="button" onClick={() => { setMode(m); setError('') }}>{TITLE[m]}</button>)}
      <p><a href="/">I’m a customer</a></p></form></main>
}
