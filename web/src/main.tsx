import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { allergenName, dietName, Profile, SignIn } from './Account.tsx'
import { api, ApiError, chat, plain, rs, say, type Cart, type Dish, type Group, type Item, type Menu, type Order, type Preview, type User } from './api.ts'
import { Chat, did, doing, type Entry } from './Chat.tsx'
import { Credits, GenieMark, Heat, Mark } from './food.tsx'
import { Connect } from './Connect.tsx'
import { Friend } from './Friend.tsx'
import { locate, meansHere } from './place.ts'
import { Partner } from './Partner.tsx'
import { Home } from './Home.tsx'
import { stepName, Ticket } from './Ticket.tsx'
import type { Said, Talk } from './Voice.tsx'
import './style.css'

const connecting = new URLSearchParams(location.search).get('connect')
const small = () => matchMedia('(max-width:820px)').matches
const active = (o?: Order) => !!o && o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
type Panel = { kind: 'profile' } | { kind: 'credits' } | { kind: 'menu'; id: string } | { kind: 'swap'; dish: Dish }

function App() {
  const [user, setUser] = useState<User | null>()
  useEffect(() => { api<{ user: User }>('GET', '/api/me').then(r => setUser(r.user), () => setUser(null)) }, [])
  if (user === undefined) return null
  if (user && connecting) return <Connect id={connecting} user={user} />
  return user ? <Shop key={user.email} user={user} setUser={setUser} /> : <SignIn done={setUser} />
}

function Shop({ user, setUser }: { user: User; setUser: (u: User | null) => void }) {
  const [cart, setCart] = useState<Cart>(), [preview, setPreview] = useState<Preview>(), [order, setOrder] = useState<Order>(), [past, setPast] = useState(false)
  const [entries, setEntries] = useState<Entry[]>([]), [ready, setReady] = useState(true), [talking, setTalking] = useState(false), [busy, setBusy] = useState(false)
  const [chatOpen, setChatOpen] = useState(false), [ticketOpen, setTicketOpen] = useState(false), [unread, setUnread] = useState(false)
  const [panel, setPanel] = useState<Panel>(), [solid, setSolid] = useState(false)
  const next = useRef(0), chatShown = useRef(false)
  chatShown.current = chatOpen

  const note = useCallback((text: string, bad = false) => {
    setEntries(x => [...x, { id: next.current++, kind: 'note', text, bad }])
    if (!chatShown.current) setUnread(true)
  }, [])
  // While friends are adding dishes, look for news every few seconds
  const [group, setGroup] = useState<Group>(), added = useRef(0), count = useRef(0)
  useEffect(() => { api<{ group: Group | null }>('GET', '/api/group').then(r => { added.current = r.group?.added.at(-1)?.id ?? 0; setGroup(r.group ?? undefined) }).catch(() => {}) }, [])
  useEffect(() => {
    if (!group?.code) return
    const t = setInterval(() => api<{ group: Group | null }>('GET', '/api/group').then(async ({ group: g }) => {
      const fresh = g?.added.filter(a => a.id > added.current) ?? []
      const fewer = (g?.added.length ?? 0) < count.current // a friend took something back
      count.current = g?.added.length ?? 0
      if (g && (fresh.length || fewer)) {
        added.current = fresh.at(-1)?.id ?? added.current
        setCart(await api<Cart>('GET', '/api/cart')); setPreview(undefined)
        for (const a of fresh) note(`${a.by} added ${a.quantity} × ${plain(a.dish)}.`)
        if (fewer && !fresh.length) note('A friend took a dish back. Check your ticket.')
      }
      setGroup(g ?? undefined)
    }).catch(() => {}), 4000)
    return () => clearInterval(t)
  }, [group?.code, note])

  const [labels, setLabels] = useState<string[]>([])
  useEffect(() => { api<{ places: { label: string; address: string }[] }>('GET', '/api/me/places').then(r => setLabels(r.places.filter(p => p.address !== user.address).map(p => p.label)), () => {}) }, [user])
  const showTicket = () => { if (!small()) setTicketOpen(true) }

  useEffect(() => {
    api<Cart>('GET', '/api/cart').then(async c => {
      setCart(c)
      const { orders } = await api<{ orders: Order[] }>('GET', '/api/orders')
      setPast(!!orders.length)
      if (!c.items.length && active(orders[0])) setOrder(orders[0])
    }).catch(e => note(say(e), true))
    api<{ ready: boolean; messages: { role: string; text: string }[] }>('GET', '/api/chat').then(r => {
      setReady(r.ready)
      setEntries(x => [...r.messages.map((m): Entry => (m.role === 'user' ? { id: next.current++, kind: 'me', text: m.text } : { id: next.current++, kind: 'genie', text: m.text, steps: [], dishes: [], done: true })), ...x])
    }).catch(() => setReady(false))
  }, [note])

  // The server pushes the order as it moves on, and the chat hears about it. The browser reconnects by itself
  const [orderId, moving, lastStatus] = [order?.order_id, active(order), useRef(order?.status)]
  lastStatus.current = order?.status
  useEffect(() => {
    if (!orderId || !moving) return
    const live = new EventSource(`/api/orders/${orderId}/events`)
    live.onmessage = e => {
      const o = JSON.parse(e.data) as Order, before = lastStatus.current
      if (!active(o)) live.close()
      setOrder(now => (now?.order_id === o.order_id ? o : now))
      if (o.status === before) return
      lastStatus.current = o.status
      note({ ACCEPTED: `${o.restaurant.name} accepted your order.`, PREPARING: 'They’re cooking now.', OUT_FOR_DELIVERY: 'Your order is out for delivery.', DELIVERED: 'Delivered. How was it? You can rate it on the ticket, or tell me.', CANCELLED: 'Your order was cancelled.' }[o.status as string] ?? stepName(o.status))
    }
    return () => live.close()
  }, [orderId, moving, note])

  /** Every change made by hand goes through here: one at a time, with errors shown. */
  const work = async (job: () => Promise<void>) => {
    if (busy || talking) return
    setBusy(true)
    try { await job() } catch (e) {
      if (e instanceof ApiError && e.code === 'unauthorized') return setUser(null)
      note(say(e), true); setChatOpen(true)
    } finally { setBusy(false) }
  }
  const change = async (dish_id: string, quantity: number, mode: 'add' | 'set', replace_cart = false) => {
    setCart(await api<Cart>('POST', '/api/cart/items', { dish_id, quantity, mode, replace_cart }))
    setPreview(undefined); setOrder(undefined)
  }
  const add = (d: Dish, replace = false) => work(async () => {
    if (active(order)) return note('This order is on its way. You can start another one when it arrives.')
    try { await change(d.dish_id, 1, 'add', replace); setPanel(undefined); showTicket() } catch (e) {
      if (e instanceof ApiError && e.code === 'different_restaurant') return setPanel({ kind: 'swap', dish: d })
      throw e
    }
  })
  const invite = () => work(async () => { added.current = 0; const { group: g } = await api<{ group: Group }>('POST', '/api/group', {}); added.current = g.added.at(-1)?.id ?? 0; setGroup(g) })
  const uninvite = () => work(async () => { await api('DELETE', '/api/group'); setGroup(undefined) })
  const review = () => work(async () => setPreview(await api<Preview>('POST', '/api/cart/preview', {})))
  const placed = (o: Order) => { setOrder(o); setPreview(undefined); setCart(undefined); setPast(true) }
  const place = () => work(async () => {
    if (!preview) return
    let id = preview.confirmation_id
    if (!id) { // Genie made this preview and keeps its id, so get our own, for the same total only
      const fresh = await api<Preview>('POST', '/api/cart/preview', {})
      if (fresh.total !== preview.total || fresh.items.length !== preview.items.length) { setPreview(fresh); return note('The order changed. Check it again before placing it.') }
      id = fresh.confirmation_id!
    }
    type Placed = { status: string; order?: Order; confirmation_id?: string; reasons?: string[] }
    const send = (confirmation_id: string) => api<Placed>('POST', '/api/orders', { confirmation_id }).catch(e => { setPreview(undefined); throw e })
    let r = await send(id)
    if (r.status !== 'placed' && preview.second && !preview.confirmation_id) r = await send(r.confirmation_id!) // Genie already showed the reasons for asking twice
    if (r.order) { placed(r.order); note(`Order placed for ${rs(r.order.total)}.`) } else setPreview({ ...preview, confirmation_id: r.confirmation_id, second: r.reasons })
  })
  const cancel = () => work(async () => { setOrder(await api<Order>('POST', `/api/orders/${order!.order_id}/cancel`, {})); note('Order cancelled.') })
  const restart = () => { setOrder(undefined); setTicketOpen(false); void work(async () => setCart(await api<Cart>('GET', '/api/cart'))) }

  /** Voice listens in through onText and the returned summary. */
  const send: Talk = async (message, onText) => {
    if (talking || busy) return
    const result: Said = { text: '', failed: false, placed: false }
    setTalking(true)
    const id = next.current++
    setEntries(x => [...x, { id: next.current++, kind: 'me', text: message }, { id, kind: 'genie', text: '', steps: [], dishes: [], done: false }])
    const edit = (f: (e: Extract<Entry, { kind: 'genie' }>) => Partial<Extract<Entry, { kind: 'genie' }>>) => setEntries(x => x.map(e => (e.id === id && e.kind === 'genie' ? { ...e, ...f(e) } : e)))
    const seen: Dish[] = []
    let onTicket = undefined as string[] | undefined
    let text = '', moved = false
    try {
      // Shared only when the person asks for it in this message
      const here = meansHere(message) ? await locate().catch(e => { note(say(e), true) }) : undefined
      await chat(message, e => {
        if (e.type === 'text') { text += e.delta; edit(() => ({ text })); onText?.(e.delta) }
        else if (e.type === 'tool') edit(x => ({ steps: [...x.steps, { id: e.id, name: e.name, text: doing(e.name), done: false }] }))
        else if (e.type === 'error') { result.failed = true; onText?.(`${text ? ' ' : ''}${e.message}`); result.text = e.message; note(e.message, true) }
        else if (e.type === 'tool_result') {
          edit(x => ({ steps: x.steps.map(s => (s.id === e.id ? { ...s, text: did(e.name, e.ok, e.data), done: true } : s)) }))
          if (!e.ok) return
          const d = e.data
          if (e.name === 'search_restaurants') seen.push(...d.restaurants.flatMap((r: any) => r.matching_dishes))
          if (e.name === 'get_menu') seen.push(...d.dishes)
          if (e.name === 'add_to_cart' || e.name === 'preview_order') onTicket = d.items.length ? d.items.map((i: any) => i.dish_id) : undefined
          if (e.name === 'add_to_cart') { result.preview = undefined; setCart(d); setPreview(undefined); setOrder(undefined); showTicket() }
          if (e.name === 'preview_order') { result.preview = d; setCart(d); setPreview(d); setOrder(undefined); showTicket() }
          if (e.name === 'set_delivery_address') { result.preview = undefined; setPreview(undefined); moved = true }
          if (e.name === 'place_order') { if (d.order) { result.placed = true; placed(d.order); showTicket() } else setPreview(p => p && { ...p, confirmation_id: undefined, second: d.reasons }) }
          if (e.name === 'track_order' || e.name === 'cancel_order') { setOrder(p => (p?.order_id === d.order_id ? { ...d, delivery: p!.delivery, arrival: p!.arrival } : d)); setPreview(undefined) }
        }
      }, here?.address ? here : undefined)
    } catch (e) { result.failed = true; result.text = say(e); onText?.(`${text ? ' ' : ''}${say(e)}`); note(say(e), true) }
    if (moved) void api<{ user: User }>('GET', '/api/me').then(r => setUser(r.user), () => {})
    // Once the ticket has changed, only its own dishes: another restaurant's version would show the wrong price
    // Otherwise the dishes Genie actually talks about, one of each kind
    const names = new Set<string>(), said = text.toLowerCase()
    const dishes = onTicket ? onTicket.flatMap(id => seen.find(d => d.dish_id === id) ?? []).slice(0, 4) : seen.filter(d => { const n = plain(d.name).toLowerCase(); return said.includes(n) && !names.has(n) && names.add(n) }).slice(0, 4)
    edit(() => ({ dishes, onTicket: !!onTicket, done: true }))
    setTalking(false)
    if (!chatShown.current) setUnread(true)
    return { ...result, text: result.failed ? result.text : text }
  }

  const allergies = user.allergens.map(allergenName), diet = dietName(user.diet)
  const checked = [user.diet !== 'nonveg' && diet, ...allergies.map(a => `no ${a}`)].filter(Boolean).join(', ') || 'Nothing to avoid'
  const replies = preview ? ['Yes, place it', 'Make it two', ...labels.slice(0, 2).map(l => `Deliver to ${l}`), 'Deliver to my current location', 'Deliver somewhere else'] : active(order) ? [order!.rider ? 'Where is my rider?' : 'Where is my order?', 'I have a problem with my order'] : order?.status === 'DELIVERED' ? ['My food was cold', 'An item is missing', 'It was great, 5 stars'] : cart?.items.length ? ['Make it two', 'Something less spicy', 'That’s all'] : [...(past ? ['My usual'] : []), 'Something spicy under 300', 'A light dinner', 'Kuch meetha chahiye']
  const front = small() && ticketOpen // on a phone only the top layer can be reached
  return <div className="app">
    <main className="shop" inert={front || (small() && chatOpen)}>
      <header className={`top${solid ? ' solid' : ''}`}><h1 className="brand">Twiggy Genie</h1>
        <button className="who" onClick={() => setPanel({ kind: 'profile' })} aria-label={`Your food profile: ${checked}`}><strong>{checked}</strong><br />{user.city}{user.budget ? `, up to ${rs(user.budget)}` : ''}</button></header>
      <Home user={user} add={add} open={id => setPanel({ kind: 'menu', id })} onScroll={setSolid} credits={() => setPanel({ kind: 'credits' })} />
      {!chatOpen && <><button className={`ask${unread ? ' new' : ''}`} aria-label={unread ? 'Ask Genie, new message' : 'Ask Genie, your food assistant'} onClick={() => { setChatOpen(true); setUnread(false) }}><GenieMark /></button>
        {!entries.length && !solid && <button className="hint" onClick={() => setChatOpen(true)}>Tell me what you’re craving</button>}</>}
    </main>
    {chatOpen && <div style={{ display: 'contents' }} inert={front}><Chat entries={entries} busy={talking || busy} ready={ready} replies={replies} waiting={!!preview} allergies={allergies} send={send} close={() => setChatOpen(false)} add={d => void add(d)}
      intro={`Hi${user.name ? ` ${user.name.split(' ')[0]}` : ''}, I’m Genie. Tell me what you feel like eating and I’ll find it${allergies.length ? `, with no ${allergies.join(' or ')}` : ''}.`}
      clear={() => work(async () => { await api('DELETE', '/api/chat'); setEntries([]) })} /></div>}
    <Ticket group={group} invite={invite} uninvite={uninvite} cart={cart} preview={preview} order={order} isOpen={ticketOpen} setOpen={setTicketOpen} busy={busy || talking} safeNote={checked} review={review} edit={() => setPreview(undefined)}
      place={place} cancel={cancel} restart={restart} note={note} setQuantity={(i: Item, q) => work(() => change(i.dish_id, q, 'set'))} />
    {panel && <Dialog close={() => setPanel(undefined)} key={panel.kind}>
      {panel.kind === 'profile' && <Profile user={user} close={() => setPanel(undefined)} saved={u => { setUser(u); setPreview(undefined); setPanel(undefined); void work(async () => setCart(await api<Cart>('GET', '/api/cart'))) }}
        logOut={() => work(async () => { await api('POST', '/api/auth/logout'); setUser(null) })} />}
      {panel.kind === 'credits' && <><header><h2>Photo credits</h2><button className="btn" onClick={() => setPanel(undefined)}>Close</button></header><p>From Wikimedia Commons, cropped and colour-adjusted. They show the type of dish, not the restaurant’s own plate.</p><Credits /></>}
      {panel.kind === 'menu' && <MenuList id={panel.id} close={() => setPanel(undefined)} add={add} />}
      {panel.kind === 'swap' && <><h2>Start a new ticket?</h2><p style={{ marginTop: 10 }}>Your ticket has dishes from {cart?.restaurant?.name}. One order covers one restaurant, so adding {plain(panel.dish.name)} removes them.</p>
        <button className="btn main" onClick={() => add(panel.dish, true)}>Replace with {plain(panel.dish.name)}</button> <button className="btn" onClick={() => setPanel(undefined)}>Keep my ticket</button></>}
    </Dialog>}
  </div>
}

function Dialog({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal() }, [])
  return <dialog ref={ref} onClose={close} onClick={e => { if (e.target === ref.current) close() }}>{children}</dialog>
}

interface Opinions { average: number | null; count: number; dishes: { dish_id: string; average: number; count: number }[]; reviews: { name: string; rating: number; comment: string; reply: string | null; created_at: string }[] }
function MenuList({ id, add, close }: { id: string; add: (d: Dish) => void; close: () => void }) {
  const [menu, setMenu] = useState<Menu>(), [error, setError] = useState(''), [said, setSaid] = useState<Opinions>()
  useEffect(() => { api<Opinions>('GET', `/api/restaurants/${id}/reviews`).then(setSaid, () => {}) }, [id])
  useEffect(() => { api<Menu>('GET', `/api/restaurants/${id}/menu`).then(setMenu, e => setError(say(e))) }, [id])
  if (!menu) return <><h2>{error ? 'The menu didn’t load' : 'Opening the menu'}</h2>{error && <p className="err">{error}</p>}<button className="btn" onClick={close}>Close</button></>
  const { restaurant: r, dishes, not_suitable_for_you: no } = menu
  return <><header><div><h2>{r.name}</h2><p className="usage">{r.cuisine}, rated {r.rating}{r.offer ? `. ${r.offer}` : ''}</p></div><button className="btn" onClick={close}>Close</button></header>
    <ul className="menu">{[...dishes].sort((a, b) => b.rating - a.rating).map(d => <li key={d.dish_id}><div><b><Mark kind={d.veg_type} />{d.name}</b><small><span>{d.rating} rated</span><span>{d.eta_minutes} min</span>{said?.dishes.filter(x => x.dish_id === d.dish_id).map(x => <span key="c">{x.average} from {x.count} customer{x.count === 1 ? '' : 's'}</span>)}<Heat n={d.spice_level} /></small></div>
      <strong>{rs(d.price)}</strong><button className="btn main" aria-label={`Add ${d.name}, ${rs(d.price)}`} onClick={() => add(d)}>Add</button></li>)}</ul>
    {!!said?.reviews.length && <details className="trace" style={{ marginTop: 18 }}><summary>What customers say</summary><ul className="menu">{said.reviews.map((r, i) => <li key={i}><div><b>{r.rating} of 5 from {r.name}</b>{r.comment && <p>{r.comment}</p>}{r.reply && <small>The restaurant: {r.reply}</small>}</div></li>)}</ul></details>}
    {!!no.length && <details className="trace" style={{ marginTop: 18 }}><summary>{no.length} dishes left out for you</summary><ul className="menu">{no.map(d => <li key={d.dish_id} className="off"><div><b>{d.name}</b><small>{d.reason}</small></div></li>)}</ul></details>}</>
}

const friendOf = new URLSearchParams(location.search).get('group')
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('partner') ? <Partner /> : friendOf ? <Friend code={friendOf} /> : <App />)
