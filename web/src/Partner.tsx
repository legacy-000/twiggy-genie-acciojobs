import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ApiError, plain, rs, say } from './api.ts'
import { Photo } from './food.tsx'
import { stepName } from './Ticket.tsx'

interface Order { order_id: string; customer: string; status: string; minutes_left: number; total: number; placed_at: string; rider_id: string | null; rider: string | null; items: { name: string; quantity: number }[]; complaints: { complaint_id: string; issue: string }[] }
interface Board { me: { name: string; role: 'manager' | 'rider' }; restaurant: { name: string; city: string }; riders: { id: string; name: string }[]; invite: string | null; orders: Order[] }
interface Metrics { orders: number; today: number; sales: number; cancelled: number; average_order: number; customers: number; restaurants: number; riders: number; groups: number; rating: { average: number | null; n: number }
  stages: { status: string; n: number }[]; top: { name: string; city: string; orders: number; sales: number }[]; issues: { issue: string; n: number }[] }
type Mode = 'login' | 'restaurant' | 'rider'
const TITLE = { login: 'Log in', restaurant: 'Register a restaurant', rider: 'Register as a rider' }

/** The restaurant and rider side, at /?partner. Separate accounts from customers. */
export function Partner() {
  const [board, setBoard] = useState<Board | { admin: Metrics } | null>(), [error, setError] = useState('')
  const load = useCallback(() => api<Board | { admin: Metrics }>('GET', '/api/partner').then(b => { setBoard(b); setError('') }, e => { if (e instanceof ApiError && e.code === 'unauthorized') setBoard(null); else setError(say(e)) }), [])
  useEffect(() => { void load() }, [load])
  const inside = !!board
  useEffect(() => { if (!inside) return; const t = setInterval(load, 3000); return () => clearInterval(t) }, [inside, load])
  if (board === undefined) return error ? <main className="friend"><p className="err">{error}</p></main> : null
  if (!board) return <Door done={load} />
  const act = (job: Promise<unknown>) => { job.then(load, e => setError(say(e))) }, logOut = <button className="link" onClick={() => act(api('POST', '/api/partner/logout', {}))}>Log out</button>
  if ('admin' in board) return <Admin m={board.admin} logOut={logOut} error={error} />
  const manager = board.me.role === 'manager', live = board.orders.filter(o => !['DELIVERED', 'CANCELLED'].includes(o.status)), past = board.orders.filter(o => !live.includes(o))
  const list = (orders: Order[]) => <ul className="jobs">{orders.map(o => <li key={o.order_id}>
    <div><h3>{stepName(o.status)}{o.minutes_left ? `, ${o.minutes_left} min left` : ''}</h3><p>{o.items.map(i => `${i.quantity} × ${plain(i.name)}`).join(', ')}</p>
      <small>{o.customer}, {rs(o.total)}, order {o.order_id}, {new Date(o.placed_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</small>
      {o.complaints.map(c => <p className="err" key={c.complaint_id}>Complaint {c.complaint_id}: {c.issue.replace(/_/g, ' ')}</p>)}</div>
    {manager && (live.includes(o) ? <label className="field">Rider<select value={o.rider_id ?? ''} disabled={!board.riders.length} onChange={e => act(api('POST', `/api/partner/orders/${o.order_id}/rider`, { rider_id: e.target.value }))}>
      <option value="" disabled>{board.riders.length ? 'Choose' : 'No riders yet'}</option>{board.riders.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label> : o.rider && <p>Rider: {o.rider}</p>)}</li>)}</ul>
  return <main className="friend partner"><h1>{board.restaurant.name}</h1><p>{board.me.name}, {manager ? 'manager' : 'rider'}, {board.restaurant.city}. {logOut}</p>
    {error && <p className="err" role="alert">{error}</p>}
    <h2>{manager ? 'Orders now' : 'Your deliveries'}</h2>{live.length ? list(live) : <p>{manager ? 'No orders right now. New ones appear here by themselves.' : 'Nothing to deliver. Your manager gives you orders.'}</p>}
    {manager && <><h2>Your riders</h2><p>{board.riders.length ? board.riders.map(r => r.name).join(', ') : 'None yet.'}</p><p>To add one, give them this code. They register at {location.host}/?partner.</p><code className="token">{board.invite}</code></>}
    {!!past.length && <><h2>Finished</h2>{list(past)}</>}
    <p className="fine">This is a demo: orders move on by themselves, and customers’ addresses are never shown here.</p></main>
}

/** Every number on one page, refreshed as orders come in. */
function Admin({ m, logOut, error }: { m: Metrics; logOut: ReactNode; error: string }) {
  const stage = (s: string) => m.stages.find(x => x.status === s)?.n ?? 0, most = Math.max(1, ...m.stages.map(s => s.n))
  const facts: [string, string | number][] = [['Orders', m.orders], ['Last 24 hours', m.today], ['Sales', rs(m.sales)], ['Average order', rs(m.average_order)], ['Customers', m.customers], ['Rating', m.rating.n ? `${m.rating.average} of 5` : 'None yet'], ['Restaurants signed up', m.restaurants], ['Riders', m.riders], ['Group orders', m.groups]]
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
  const submit = async (form: HTMLFormElement) => {
    setBusy(true); setError('')
    try { await api('POST', `/api/partner/${mode}`, Object.fromEntries(new FormData(form))); done() } catch (e) { setError(say(e)); setBusy(false) }
  }
  return <main className="gate"><div className="shot"><Photo art="hero" /></div><div className="pitch"><h1>For restaurants and riders.</h1><p>See orders as customers place them, and send them out.</p></div>
    <form key={mode} onSubmit={e => { e.preventDefault(); void submit(e.currentTarget) }}><h2>{TITLE[mode]}</h2>
      {mode === 'restaurant' && <><label className="field">Find your restaurant<input value={q} onChange={e => setQ(e.target.value)} placeholder="Name or city" /></label>
        <label className="field">Restaurant<select name="restaurant_id" required>{places.map(p => <option key={p.restaurant_id} value={p.restaurant_id}>{p.name}, {p.city}</option>)}</select></label></>}
      {mode === 'rider' && <label className="field">Code from your manager<input name="code" required maxLength={40} autoComplete="off" /></label>}
      {mode !== 'login' && <label className="field">Your name<input name="name" required maxLength={60} autoComplete="name" /></label>}
      <label className="field">Email<input name="email" type="email" required autoComplete="email" /></label>
      <label className="field">Password<input name="password" type="password" required minLength={mode === 'login' ? 1 : 8} placeholder={mode === 'login' ? '' : 'At least 8 characters'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
      {error && <p className="err" role="alert">{error}</p>}<button className="btn main" disabled={busy}>{mode === 'login' ? 'Log in' : 'Register'}</button>
      {(Object.keys(TITLE) as Mode[]).filter(m => m !== mode).map(m => <button key={m} className="link" type="button" onClick={() => { setMode(m); setError('') }}>{TITLE[m]}</button>)}
      <p><a href="/">I’m a customer</a></p></form></main>
}
