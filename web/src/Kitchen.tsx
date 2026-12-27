import { useCallback, useEffect, useState } from 'react'
import { allergenName } from './Account.tsx'
import { api, rs, say } from './api.ts'

interface Dish { dish_id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[]; added: boolean }
interface Offer { percent: number; min_subtotal: number; max_discount: number; dish_ids: string[] | null }
interface Menu { dishes: Dish[]; offer: Offer | null }
interface Reviews { average: number | null; count: number; dishes: { dish_id: string; name: string; average: number; count: number }[]; reviews: { order_id: string; name: string; rating: number; issues: string[]; comment: string; shared: boolean; reply: string | null }[] }
const ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']
const FILTERS: [string, (d: Dish) => boolean][] = [['Vegetarian', d => d.veg_type === 'veg'], ['Non-vegetarian', d => d.veg_type === 'nonveg'], ['Spicy', d => d.spice_level >= 3], ['Mild', d => d.spice_level <= 1], ['Under ₹200', d => d.price < 200], ['₹200 and over', d => d.price >= 200], ['Added by you', d => d.added]]

/** The manager's menu, offer and reviews. */
export function Kitchen() {
  const [menu, setMenu] = useState<Menu>(), [reviews, setReviews] = useState<Reviews>(), [error, setError] = useState(''), [note, setNote] = useState('')
  const [picked, setPicked] = useState<Set<string> | null>(null), [filter, setFilter] = useState(-1)
  const show = (m: Menu) => { setMenu(m); setPicked(m.offer?.dish_ids ? new Set(m.offer.dish_ids) : null) }
  const loadReviews = useCallback(() => api<Reviews>('GET', '/api/partner/reviews').then(setReviews), [])
  useEffect(() => { Promise.all([api<Menu>('GET', '/api/partner/menu').then(show), loadReviews()]).catch(e => setError(say(e))) }, [loadReviews])
  const attempt = (job: Promise<unknown>, done: string) => { setError(''); setNote(''); return job.then(() => { setNote(done); return true }, e => { setError(say(e)); return false }) }
  if (!menu) return error ? <p className="err">{error}</p> : null
  const seen = menu.dishes.filter(filter < 0 ? () => true : FILTERS[filter]![1])
  const addDish = async (form: HTMLFormElement) => {
    const f = new FormData(form), n = (k: string) => Number(f.get(k))
    const body = { name: f.get('name'), price: n('price'), prep_minutes: n('prep_minutes'), spice_level: n('spice_level'), veg_type: f.get('veg_type'), jain_friendly: f.has('jain'), allergens: f.getAll('allergens'), allergens_checked: f.has('checked') }
    if (await attempt(api<Menu>('POST', '/api/partner/dishes', body).then(show), `${body.name} is on your menu.`)) form.reset()
  }
  const saveOffer = (form: HTMLFormElement) => {
    const f = new FormData(form), n = (k: string) => Number(f.get(k))
    void attempt(api<Menu>('PUT', '/api/partner/offer', { percent: n('percent'), min_subtotal: n('min_subtotal'), max_discount: n('max_discount'), dish_ids: picked && [...picked] }).then(show), 'Offer saved. Customers see it now.')
  }
  const toggle = (id: string) => setPicked(p => { const s = new Set(p); if (!s.delete(id)) s.add(id); return s })
  return <><p role="status">{note}</p>{error && <p className="err" role="alert">{error}</p>}
    <details className="trace"><summary>Your offer{menu.offer ? `: ${menu.offer.percent}% off` : ''}</summary>
      <form className="sheet" key={JSON.stringify(menu.offer)} onSubmit={e => { e.preventDefault(); saveOffer(e.currentTarget) }}>
        <div className="trio"><label className="field">Percent off<input name="percent" type="number" required min={5} max={60} defaultValue={menu.offer?.percent ?? 20} /></label>
          <label className="field">From, ₹<input name="min_subtotal" type="number" required min={0} max={5000} defaultValue={menu.offer?.min_subtotal ?? 300} /></label>
          <label className="field">At most, ₹<input name="max_discount" type="number" required min={10} max={1000} defaultValue={menu.offer?.max_discount ?? 100} /></label></div>
        <label className="field">Which dishes?<select value={picked ? 'some' : 'all'} onChange={e => setPicked(e.target.value === 'all' ? null : new Set())}><option value="all">The whole menu</option><option value="some">Only the dishes I choose</option></select></label>
        {picked && <><label className="field">Show<select value={filter} onChange={e => setFilter(Number(e.target.value))}><option value={-1}>All dishes</option>{FILTERS.map(([name], i) => <option key={name} value={i}>{name}</option>)}</select></label>
          <p><button className="link" type="button" onClick={() => setPicked(p => new Set([...p!, ...seen.map(d => d.dish_id)]))}>Choose these {seen.length}</button> <button className="link" type="button" onClick={() => setPicked(new Set())}>Clear all</button> {picked.size} chosen</p>
          <div className="picks">{seen.map(d => <label key={d.dish_id}><input type="checkbox" checked={picked.has(d.dish_id)} onChange={() => toggle(d.dish_id)} />{d.name}, {rs(d.price)}</label>)}</div></>}
        <button className="btn main" disabled={picked?.size === 0}>Save offer</button>{menu.offer && <button className="link" type="button" onClick={() => void attempt(api<Menu>('DELETE', '/api/partner/offer').then(show), 'Offer ended.')}>End the offer</button>}</form></details>
    <details className="trace"><summary>Add a dish</summary><form className="sheet" onSubmit={e => { e.preventDefault(); void addDish(e.currentTarget) }}>
      <label className="field">Name<input name="name" required minLength={3} maxLength={40} /></label>
      <div className="trio"><label className="field">Price, ₹<input name="price" type="number" required min={10} max={5000} /></label><label className="field">Minutes to cook<input name="prep_minutes" type="number" required min={1} max={120} defaultValue={15} /></label>
        <label className="field">Spice, 0 to 5<input name="spice_level" type="number" required min={0} max={5} defaultValue={1} /></label></div>
      <label className="field">Type<select name="veg_type"><option value="veg">Vegetarian</option><option value="egg">Contains egg</option><option value="nonveg">Non-vegetarian</option></select></label>
      <fieldset><legend>Contains</legend><div className="picks">{ALLERGENS.map(a => <label key={a}><input type="checkbox" name="allergens" value={a} />{allergenName(a)}</label>)}</div></fieldset>
      <div className="picks"><label><input type="checkbox" name="jain" />Suitable for a Jain diet</label><label><input type="checkbox" name="checked" required />I checked the allergens</label></div>
      <button className="btn main">Add to menu</button></form>
      {menu.dishes.some(d => d.added) && <ul className="menu">{menu.dishes.filter(d => d.added).map(d => <li key={d.dish_id}><div><b>{d.name}</b></div><strong>{rs(d.price)}</strong><button className="btn" onClick={() => void attempt(api<Menu>('DELETE', `/api/partner/dishes/${d.dish_id}`).then(show), `${d.name} was removed.`)}>Remove</button></li>)}</ul>}</details>
    <details className="trace"><summary>Reviews{reviews?.count ? `: ${reviews.average} of 5 from ${reviews.count}` : ''}</summary>{!reviews?.count && <p>No reviews yet.</p>}
      {!!reviews?.dishes.length && <ul className="menu">{reviews.dishes.map(d => <li key={d.dish_id}><div><b>{d.name}</b></div><strong>{d.average} of 5, {d.count} rating{d.count === 1 ? '' : 's'}</strong></li>)}</ul>}
      <ul className="jobs">{reviews?.reviews.map(r => <li key={r.order_id}><div><h3>{r.rating} of 5 from {r.name}</h3>{r.comment && <p>{r.comment}</p>}{!!r.issues.length && <p>{r.issues.map(i => i.replace(/_/g, ' ')).join(', ')}</p>}
        <small>{r.shared ? 'Customers can read this' : 'Only you can read this'}, order {r.order_id}</small>{r.reply && <p>You answered: {r.reply}</p>}</div>
        <form onSubmit={e => { e.preventDefault(); const f = e.currentTarget; void attempt(api('POST', `/api/partner/reviews/${r.order_id}`, { reply: new FormData(f).get('reply') }).then(loadReviews), 'Answer saved.').then(ok => { if (ok) f.reset() }) }}>
          <label className="field">{r.reply ? 'Change your answer' : 'Your answer'}<input name="reply" required maxLength={300} /></label><button className="btn">Save</button></form></li>)}</ul></details>
    <p className="fine">Dishes: {menu.dishes.length}. Dishes from the original menu cannot be changed here.</p></>
}
