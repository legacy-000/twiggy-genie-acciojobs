import { useEffect, useRef, useState } from 'react'
import { api, plain, rs, say, type Cart, type Group, type Item, type Order, type Preview } from './api.ts'
import { AddedList } from './Friend.tsx'
import { artFor, Photo } from './food.tsx'
import { RiderMap } from './RiderMap.tsx'

const STEPS: [string, string, string][] = [['PLACED', 'Placed', 'Order sent to the kitchen'], ['ACCEPTED', 'Accepted', 'The restaurant has your order'], ['PREPARING', 'Preparing', 'Your food is being cooked'], ['OUT_FOR_DELIVERY', 'Out for delivery', 'On the way to you'], ['DELIVERED', 'Delivered', 'Enjoy your meal']]
export const stepName = (status: string) => STEPS.find(s => s[0] === status)?.[1] ?? 'Cancelled'
const ISSUES: [string, string][] = [['late', 'Arrived late'], ['missing_item', 'Missing item'], ['wrong_item', 'Wrong item'], ['cold', 'Food was cold'], ['allergy_concern', 'Allergy concern']]

interface Props {
  group?: Group; invite: () => void; uninvite: () => void
  cart?: Cart; preview?: Preview; order?: Order; isOpen: boolean; setOpen: (open: boolean) => void; busy: boolean; safeNote: string
  setQuantity: (i: Item, quantity: number) => void; review: () => void; edit: () => void; place: () => void; cancel: () => void; restart: () => void; note: (text: string) => void
}

export function Ticket(p: Props) {
  const { cart, preview, order } = p, items = order?.items ?? cart?.items ?? [], n = items.reduce((a, i) => a + i.quantity, 0)
  const total = order?.total ?? preview?.total ?? cart?.total ?? 0, place = (order ?? cart)?.restaurant?.name
  const label = order ? (order.status === 'DELIVERED' ? 'Rate your order' : order.status === 'CANCELLED' ? 'Order cancelled' : stepName(order.status)) : preview ? 'Ready to confirm' : n ? 'Your ticket' : 'Ticket is empty'
  const cooking = order?.status === 'PREPARING', gone = order && ['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].includes(order.status)
  return <aside className={`wall${p.isOpen ? ' open' : ''}${n ? '' : ' empty'}`} aria-label="Your order ticket">
    <button className="peek" aria-label={`${label}, ${n ? rs(total) : 'no items'}`} aria-expanded={p.isOpen} aria-controls="ticket" onClick={() => p.setOpen(!p.isOpen)}>
      <span><b>{label}</b><span>{order && !gone ? `About ${order.minutes_left} min left` : n ? `${n} item${n > 1 ? 's' : ''} from ${place}` : 'Add a dish'}</span></span>
      <span className="amount">{n ? rs(total) : ''}</span>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M5 15l7-7 7 7" /></svg>
    </button>
    <div className="rail" aria-hidden="true" />
    <div className="hang" inert={!p.isOpen}>
      <div className="ticket" id="ticket">
        {order ? <Placed {...p} order={order} key={order.order_id} /> : preview ? <Check {...p} preview={preview} /> : <Edit {...p} />}
      </div>
      <div className="counter" aria-hidden="true"><div className="slab">{!gone && items.slice(0, 4).map(i => <figure key={i.dish_id}>
        <div className="dishplate"><span><Photo art={artFor(i.name)} name={i.name} /></span></div>
        {cooking && <svg className="steam" viewBox="0 0 60 60"><path d="M14 56q-12-14 0-27t0-26" /><path d="M42 56q-12-14 0-27t0-26" /></svg>}
        {i.quantity > 1 && <b>{i.quantity}</b>}</figure>)}</div></div>
    </div>
  </aside>
}

function Rows({ items, change, busy }: { items: Item[]; change?: Props['setQuantity']; busy?: boolean }) {
  return <ul className="rows">{items.map(i => <li className="row" key={i.dish_id}>
    <span className="name">{change ? '' : `${i.quantity} × `}{i.name}</span><span className="amt">{rs(i.line_total)}</span>
    {change && <span className="step"><button aria-label={`One fewer ${i.name}`} disabled={busy} onClick={() => change(i, i.quantity - 1)}>−</button><output>{i.quantity}</output><button aria-label={`One more ${i.name}`} disabled={busy} onClick={() => change(i, i.quantity + 1)}>+</button></span>}
  </li>)}</ul>
}
const Sum = ({ c }: { c: { subtotal: number; discount: number; total: number } }) => <>
  {!!c.discount && <><div><dt>Dishes</dt><dd>{rs(c.subtotal)}</dd></div><div className="saved"><dt>Offer</dt><dd>−{rs(c.discount)}</dd></div></>}
  <div className="total"><dt>Total</dt><dd>{rs(c.total)}</dd></div></>

/** The link friends open to add their own dishes, and what they have added so far. */
function Friends({ group, invite, uninvite, note, busy }: Props) {
  if (!group) return <button className="btn" onClick={invite} disabled={busy}>Order with friends</button>
  const link = `${location.origin}/?group=${group.code}`
  return <section className="friends"><h3>Ordering with friends</h3><p className="fine">Send them this link. They add dishes, and only you can place the order. It works for 2 hours.</p>
    <code className="token">{link}</code><button className="btn" onClick={() => { navigator.clipboard.writeText(link).then(() => note('Group link copied.'), () => note('Select the link and copy it.')) }}>Copy link</button>
    <p className="fine">{group.members.length ? `Joined: ${group.members.join(', ')}` : 'Nobody has joined yet.'}</p>{!!group.added.length && <AddedList added={group.added} />}
    <button className="link" onClick={uninvite} disabled={busy}>Close the link</button></section>
}

function Edit(p: Props) {
  const { cart, setQuantity, review, busy } = p
  if (!cart?.items.length) return <><h2>Your ticket is empty</h2><p className="sub">Pick a dish, or ask Genie for one.</p><div className="empty" aria-hidden="true"><span /><span /><span /></div></>
  return <><h2>{cart.restaurant!.name}</h2><p className="sub">About {cart.eta_minutes} min to you</p>
    <Rows items={cart.items} change={setQuantity} busy={busy} /><dl className="sum"><Sum c={cart} /></dl>
    <div className="acts"><button className="btn main" onClick={review} disabled={busy}>Review order</button><Friends {...p} /></div><p className="fine">Nothing is ordered until you say yes.</p></>
}

function Check({ preview: v, edit, place, busy, safeNote }: Props & { preview: Preview }) {
  return <><h2>{v.second ? 'Please confirm again' : 'Check your order'}</h2><p className="sub">{v.restaurant!.name}</p><Rows items={v.items} />
    <dl className="sum"><div><dt>Deliver to</dt><dd>{v.delivery_address}</dd></div><div><dt>Arrives in</dt><dd>About {v.eta_minutes} min</dd></div>
      {safeNote !== 'Nothing to avoid' && <div><dt>Checked for</dt><dd>{safeNote}</dd></div>}<Sum c={v} /></dl>
    {v.second ? <p className="warn">Look again: {v.second.join(' and ')}.</p> : v.over_budget_by > 0 && <p className="warn">{rs(v.over_budget_by)} over your usual {rs(v.budget!)}</p>}
    <div className="acts"><button className="btn main" onClick={place} disabled={busy}>{v.second ? 'Yes, place for' : 'Place order for'} {rs(v.total)}</button><button className="btn" onClick={edit} disabled={busy}>Change order</button></div>
    <p className="fine">This preview is valid for 10 minutes. Pay on delivery: this is a demo, so no money is taken.</p></>
}

const STOP = [62, 62, 62, 178, 268]
function Road({ step }: { step: number }) {
  const rider = useRef<SVGGElement>(null), was = useRef(step)
  useEffect(() => {
    const [from, to] = [STOP[was.current]!, STOP[step]!]
    was.current = step
    if (from !== to && !matchMedia('(prefers-reduced-motion:reduce)').matches) rider.current?.animate([{ transform: `translate(${from}px,0)` }, { transform: `translate(${to}px,0)` }], { duration: 1800, easing: 'ease-in-out' })
  }, [step])
  const ink = { stroke: 'var(--ink)' }, fill = { fill: 'var(--ink)' }
  return <svg className="road" viewBox="0 0 400 128" aria-hidden="true"><g fill="none" style={ink} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
    <g opacity=".35"><path d="M104 108V62h26v46M130 108V44h30v64M160 108V72h22v36M212 108V54h28v54M240 108V34h24v74M264 108V66h26v42M112 72h8M112 84h8M140 56h9M140 70h9M222 66h8M222 80h8M248 48h8M248 62h8M248 76h8" /></g>
    <path d="M8 108V58h78v50" fill="var(--pink)" /><path d="M2 58l8-22h74l8 22z" style={fill} /><path d="M2 58q7 12 15 0 7 12 15 0 7 12 15 0 7 12 15 0 7 12 15 0 7 12 15 0" fill="#fff" /><path d="M18 78h28v18H18zM58 108V76h18v32" />
    <path d="M326 108V66l32-28 34 28v42z" fill="var(--pink)" /><path d="M320 70l38-34 40 34" /><path d="M350 108V84h17v24" style={fill} /><path d="M334 78h8v8h-8zM376 78h8v8h-8z" />
    <path d="M0 110h400" /><path d="M6 121h388" strokeDasharray="12 11" /></g>
    <g ref={rider} transform={`translate(${STOP[step]} 0)`}><path d="M10 100l6-18h22l7 15 5-27-7-5" fill="none" stroke="#d96f4b" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /><path d="M27 80l4-20 13 9" fill="none" style={ink} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" /><circle cx="33" cy="47" r="8" style={fill} /><rect x="-3" y="53" width="24" height="25" rx="2" fill="#f7b52c" style={ink} strokeWidth="2.5" /><circle cx="10" cy="101" r="8.5" fill="#1a120c" style={ink} strokeWidth="4" /><circle cx="50" cy="101" r="8.5" fill="#1a120c" style={ink} strokeWidth="4" /></g></svg>
}

function Placed({ order: o, cancel, restart, note, busy }: Props & { order: Order }) {
  const [sent, setSent] = useState(false)
  if (o.status === 'CANCELLED' || sent) return <><h2>{sent ? 'Thanks for the feedback' : 'Order cancelled'}</h2><p className="sub">{sent ? 'It’s saved with this order.' : 'The restaurant won’t prepare this order.'}</p>
    <Rows items={o.items} /><dl className="sum"><Sum c={o} /></dl><div className="acts"><button className="btn main" onClick={restart}>Start a new order</button></div></>
  if (o.status === 'DELIVERED') return <Rate order={o} skip={restart} done={m => { note(m); setSent(true) }} />
  const step = STEPS.findIndex(s => s[0] === o.status)
  return <><h2>{o.restaurant.name}</h2><p className="sub">{o.arrival ? `${o.arrival.late ? 'Running late. Now expected' : 'Arriving'} around ${new Date(o.arrival.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : `About ${o.minutes_left} min left`}</p>
    <div className="stamp hit">Placed<small>{new Date(o.placed_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</small></div>{o.rider ? <RiderMap rider={o.rider} name={o.delivery?.rider} /> : <Road step={step} />}
    {o.delivery?.code && <div className="handover"><p>{o.delivery.rider} is {o.delivery.picked_up_at ? 'bringing your food' : 'picking up your food'}. Give this code only when you have it in your hands.</p><b>{o.delivery.code}</b></div>}
    <ol className="track">{STEPS.map(([k, name, text], i) => <li key={k} className={i < step ? 'past' : i === step ? 'now' : ''} aria-current={i === step ? 'step' : undefined}>{name}{i === step && <small>{text}</small>}</li>)}</ol>
    <Rows items={o.items} /><dl className="sum"><Sum c={o} /></dl>
    {o.can_cancel && <div className="acts"><button className="btn" onClick={cancel} disabled={busy}>Cancel order</button></div>}
    <p className="fine">Order {o.order_id}. Demo deliveries run faster than real time.</p></>
}

function Rate({ order, done, skip }: { order: Order; done: (message: string) => void; skip: () => void }) {
  const [rating, setRating] = useState(0), [issues, setIssues] = useState<string[]>([]), [comment, setComment] = useState(''), [stars, setStars] = useState<Record<string, number>>({}), [share, setShare] = useState(false), [error, setError] = useState('')
  const send = async () => {
    if (!rating) return setError('Choose a star rating to send your feedback.')
    try { done((await api<{ message: string }>('POST', `/api/orders/${order.order_id}/feedback`, { rating, issues, comment, share, dishes: Object.entries(stars).map(([dish_id, stars]) => ({ dish_id, stars })) })).message) } catch (e) { setError(say(e)) }
  }
  return <form onSubmit={e => { e.preventDefault(); void send() }}><h2>How was it?</h2><p className="sub">Delivered from {order.restaurant.name}</p>
    <fieldset><legend>Your rating</legend><div className="stars">{[1, 2, 3, 4, 5].map(i => <label key={i} className={i <= rating ? 'on' : ''}><input className="sr" type="radio" name="r" checked={i === rating} onChange={() => { setRating(i); setError('') }} aria-label={`${i} star${i > 1 ? 's' : ''}`} />
      <svg viewBox="0 0 24 24" aria-hidden="true"><path strokeLinejoin="round" d="M12 2.800l2.800 6 6.500.8-4.800 4.500 1.300 6.500L12 17.400l-5.800 3.200 1.300-6.500L2.700 9.600l6.500-.8z" /></svg></label>)}</div></fieldset>
    <fieldset><legend>Each dish (optional)</legend>{order.items.map(i => <label className="field dishrate" key={i.dish_id}>{plain(i.name)}<select value={stars[i.dish_id] ?? ''} onChange={e => setStars(s => { const { [i.dish_id]: _, ...rest } = s; return e.target.value ? { ...rest, [i.dish_id]: Number(e.target.value) } : rest })}><option value="">Not rated</option>{[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} of 5</option>)}</select></label>)}</fieldset>
    <fieldset><legend>Anything wrong?</legend><div className="issues">{ISSUES.map(([k, t]) => <label key={k}><input className="sr" type="checkbox" checked={issues.includes(k)} onChange={() => setIssues(x => (x.includes(k) ? x.filter(y => y !== k) : [...x, k]))} />{t}</label>)}</div></fieldset>
    <fieldset><legend><label htmlFor="cm">Tell us more (optional)</label></legend><textarea id="cm" maxLength={1000} value={comment} onChange={e => setComment(e.target.value)} /></fieldset>
    <label className="tick"><input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} />Show my first name, stars and comment to other customers</label>
    {error && <p className="warn" role="alert">{error}</p>}<div className="acts"><button className="btn main">Send feedback</button><button className="btn" type="button" onClick={skip}>Start a new order</button></div></form>
}
