import { useEffect, useState } from 'react'
import { Avoid } from './Account.tsx'
import { api, plain, rs, say, type Added, type Dish } from './api.ts'
import { Heat, Mark, Photo } from './food.tsx'

interface Menu { host: string; restaurant: string; me: string; left_out: number; added: Added[]; dishes: Dish[] }

/** What a friend sees after opening a group link. No account: a name, what they cannot eat, and the menu. */
export function Friend({ code }: { code: string }) {
  const key = `twiggy-group-${code}`
  const [token, setToken] = useState(() => sessionStorage.getItem(key) ?? ''), [about, setAbout] = useState<{ host: string; restaurant: string }>()
  const [menu, setMenu] = useState<Menu>(), [error, setError] = useState(''), [busy, setBusy] = useState(false), [note, setNote] = useState('')
  const url = `/api/group/${code}`
  useEffect(() => { api<{ host: string; restaurant: string }>('GET', url).then(setAbout, e => setError(say(e))) }, [url])
  useEffect(() => {
    if (!token) return
    const load = () => api<Menu>('GET', `${url}/menu`, undefined, token).then(setMenu, e => setError(say(e)))
    void load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [url, token])
  const attempt = async (job: () => Promise<void>) => { setBusy(true); setError(''); try { await job() } catch (e) { setError(say(e)) } finally { setBusy(false) } }
  const join = (form: HTMLFormElement) => attempt(async () => {
    const f = new FormData(form), r = await api<{ token: string }>('POST', `${url}/join`, { name: f.get('name'), diet: f.get('diet'), allergens: f.getAll('allergens') })
    sessionStorage.setItem(key, r.token); setToken(r.token)
  })
  const add = (d: Dish) => attempt(async () => {
    const r = await api<{ added: Added[] }>('POST', `${url}/items`, { dish_id: d.dish_id, quantity: 1 }, token)
    setMenu(m => m && { ...m, added: r.added }); setNote(`Added ${plain(d.name)} to ${menu!.host}’s order.`)
  })

  const remove = (a: Added) => attempt(async () => {
    const r = await api<{ added: Added[] }>('DELETE', `${url}/items/${a.id}`, undefined, token)
    setMenu(m => m && { ...m, added: r.added }); setNote(`Removed ${plain(a.dish)}.`)
  })

  if (!menu) return <main className="gate"><div className="shot"><Photo art="hero" /></div>
    <div className="pitch"><h1>{about ? `${about.host} is ordering.` : 'Group order'}</h1><p>{about ? `Pick what you want from ${about.restaurant}. ${about.host} places one order for everyone.` : ''}</p></div>
    {about && !token ? <form onSubmit={e => { e.preventDefault(); void join(e.currentTarget) }}><h2>Join the order</h2>
      <label className="field">Your name<input name="name" required maxLength={40} autoComplete="given-name" /></label><Avoid />
      {error && <p className="err" role="alert">{error}</p>}<button className="btn main" disabled={busy}>See the menu</button></form>
      : <form><h2>{error || 'Opening the menu'}</h2></form>}</main>
  return <main className="friend"><h1>{menu.restaurant}</h1><p>Hi {menu.me}. What you add goes on {menu.host}’s order, and only {menu.host} can place it.</p>
    {error && <p className="err" role="alert">{error}</p>}<p role="status">{note}</p>
    {!!menu.added.length && <><h2>Added by friends</h2><AddedList added={menu.added} remove={busy ? undefined : a => void remove(a)} /></>}
    <h2>Menu for you</h2>{!!menu.left_out && <p>{menu.left_out} dishes are left out because they do not suit everyone at the table.</p>}
    <ul className="menu">{[...menu.dishes].sort((a, b) => b.rating - a.rating).map(d => <li key={d.dish_id}><div><b><Mark kind={d.veg_type} />{d.name}</b><small><span>{d.rating} rated</span><Heat n={d.spice_level} /></small></div>
      <strong>{rs(d.price)}</strong><button className="btn main" disabled={busy} aria-label={`Add ${d.name}, ${rs(d.price)}`} onClick={() => void add(d)}>Add</button></li>)}</ul></main>
}

export const AddedList = ({ added, remove }: { added: Added[]; remove?: (a: Added) => void }) => <ul className="added">{added.map(a => <li key={a.id}><b>{a.by}</b> {a.quantity} × {plain(a.dish)}{a.gone && ', taken off by the host'} {remove && a.mine && <button className="link" onClick={() => remove(a)}>Remove</button>}</li>)}</ul>
