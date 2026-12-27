import { useEffect, useRef, useState } from 'react'
import { plain, rs, type Dish } from './api.ts'
import { artFor, GenieMark, Heat, Mark, Photo } from './food.tsx'
import { canListen } from './speech.ts'
import { Voice, type Talk } from './Voice.tsx'

export interface Step { id: string; name: string; text: string; done: boolean }
export type Entry = { id: number } & ({ kind: 'me'; text: string } | { kind: 'note'; text: string; bad?: boolean } | { kind: 'genie'; text: string; steps: Step[]; dishes: Dish[]; onTicket?: boolean; done: boolean })

const DOING: Record<string, string> = { search_restaurants: 'Searching nearby', get_menu: 'Reading the menu', add_to_cart: 'Updating your ticket', view_cart: 'Checking your ticket', preview_order: 'Preparing your preview', place_order: 'Placing your order', track_order: 'Checking your order', cancel_order: 'Cancelling the order', submit_feedback: 'Saving your feedback', file_complaint: 'Recording your complaint', list_complaints: 'Checking your complaints', set_delivery_address: 'Changing the address' }
export const doing = (tool: string) => DOING[tool] ?? 'Working'
/** What a tool call did, in plain words. */
export function did(tool: string, ok: boolean, d: any): string {
  if (!ok) return d?.error?.message ?? 'That step failed.'
  switch (tool) {
    case 'search_restaurants': return `Found ${d.total_found} place${d.total_found === 1 ? '' : 's'}${d.hidden_for_safety.dishes ? ` and hid ${d.hidden_for_safety.dishes} dishes (${d.hidden_for_safety.reasons.join(', ')})` : ''}`
    case 'get_menu': return `Read the menu at ${d.restaurant.name}`
    case 'add_to_cart': return d.items.length ? `Ticket is now ${d.items.map((i: any) => `${i.quantity} ${plain(i.name)}`).join(', ')}` : 'Emptied the ticket'
    case 'preview_order': return `Prepared a preview for ${rs(d.total)}. Nothing ordered yet`
    case 'place_order': return d.status === 'placed' ? `Placed order ${d.order.order_id}` : 'Paused the order until you confirm again'
    case 'track_order': return `Order is ${d.status.toLowerCase().replace(/_/g, ' ')}${d.rider ? `, rider ${d.rider.distance_km} km away` : ''}`
    case 'cancel_order': return 'Cancelled the order'
    case 'file_complaint': return `${d.already_recorded ? 'Found' : 'Recorded'} complaint ${d.complaint.complaint_id}`
    case 'list_complaints': return `Found ${d.complaints.length} complaint${d.complaints.length === 1 ? '' : 's'}`
    case 'set_delivery_address': return `Delivering to ${d.delivery_address}, ${d.city}`
    default: return doing(tool)
  }
}

interface Props { entries: Entry[]; busy: boolean; ready: boolean; replies: string[]; intro: string; waiting: boolean; allergies: string[]; send: Talk; close: () => void; clear: () => void; add: (d: Dish) => void }

export function Chat({ entries, busy, ready, replies, intro, waiting, allergies, send, close, clear, add }: Props) {
  const [text, setText] = useState(''), log = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), mic = useRef<HTMLButtonElement>(null), [voice, setVoice] = useState(false)
  useEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }) }, [entries])
  return <section className="chat" aria-label="Chat with Genie">
    <header className="chead" inert={voice}><GenieMark /><div><h2>Genie</h2><p>{ready ? 'Asks before ordering' : 'Not connected to an AI yet'}</p></div>
      {!!entries.length && <button className="link" style={{ width: 'auto', borderRadius: 8, padding: '0 8px' }} onClick={clear} disabled={busy}>New chat</button>}
      <button aria-label="Close chat" onClick={close}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></header>
    <div className="log" inert={voice} ref={log} tabIndex={0} aria-label="Conversation"><div className="thread" role="log" aria-live="polite">
      <div className="genie"><p>{ready ? intro : 'Genie needs an AI key before it can chat. You can still browse, fill your ticket and order.'}</p></div>
      {entries.map(e => e.kind === 'me' ? <div key={e.id} className="me">{e.text}</div> : e.kind === 'note' ? <div key={e.id} className={`note${e.bad ? ' bad' : ''}`}>{e.text}</div> : <Reply key={e.id} e={e} add={add} />)}
    </div></div>
    <div className="foot">
      {voice && <Voice talk={send} waiting={waiting} allergies={allergies} close={() => { setVoice(false); setTimeout(() => mic.current?.focus()) }} />}
      <div className="replies" inert={voice} role="group" aria-label="Suggested replies">{ready && !busy && replies.map(r => <button key={r} onClick={() => void send(r)}>{r}</button>)}</div>
      <form className="bar" inert={voice} autoComplete="off" onSubmit={e => { e.preventDefault(); if (text.trim() && !busy) { void send(text.trim()); setText('') } }}>
        <label className="sr" htmlFor="say">Message Genie</label><input id="say" ref={input} value={text} onChange={e => setText(e.target.value)} placeholder="Message Genie" maxLength={1000} disabled={!ready} />
        {canListen() && <button className="round" type="button" ref={mic} aria-label="Order by voice" disabled={busy || !ready} onClick={() => setVoice(true)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg></button>}
        <button className="btn main send" disabled={busy || !ready}>Send</button></form>
    </div>
  </section>
}

function Reply({ e, add }: { e: Extract<Entry, { kind: 'genie' }>; add: (d: Dish) => void }) {
  const running = e.steps.find(s => !s.done), last = e.steps.at(-1)
  return <div className="genie">
    {last && !running && <details className="trace"><summary>{last.text}</summary><ul>{e.steps.map(s => <li key={s.id}><b>{doing(s.name)}</b><br />{s.text}</li>)}</ul></details>}
    {!e.done && (running || !e.text) && <div className="busy"><i />{running ? running.text : 'Thinking'}</div>}
    {e.text && <p style={{ whiteSpace: 'pre-line' }}>{e.text}</p>}
    {!!e.dishes.length && <ul className="dishes">{e.dishes.map(d => <li className="dish" key={d.dish_id}><div className="pic"><Photo art={artFor(d.name)} name={d.name} /></div>
      <h3><Mark kind={d.veg_type} />{d.name}</h3><p className="facts"><span>{d.rating} rated</span><span>{d.eta_minutes} min</span><Heat n={d.spice_level} /></p>
      <div className="buy" style={{ paddingTop: 10 }}><span className="price">{rs(d.price)}</span>{e.onTicket ? <span>On your ticket</span> : <button className="btn" aria-label={`Add ${d.name}, ${rs(d.price)}`} onClick={() => add(d)}>Add</button>}</div></li>)}</ul>}
  </div>
}
