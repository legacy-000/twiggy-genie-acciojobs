import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { api, say, type User } from './api.ts'
import { CITIES, describe, locate, search, type Spot } from './place.ts'
import { at, TILE, whereIs } from './RiderMap.tsx'

interface Place extends Spot { id: number; label: string }
interface Point { lat: number; lng: number }
const TALL = 280

/** A map to drag under a fixed pin. Like the rider map, it is only OpenStreetMap pictures, so there is no map library to load. */
function PinMap({ start, use, busy }: { start: Point; use: (p: Point) => void; busy: boolean }) {
  const [mid, setMid] = useState(start), [zoom, setZoom] = useState(16), [wide, setWide] = useState(350)
  const box = useRef<HTMLDivElement>(null), held = useRef<{ x: number; y: number }>(undefined)
  useEffect(() => { const o = new ResizeObserver(() => { if (box.current) setWide(box.current.clientWidth) }); o.observe(box.current!); return () => o.disconnect() }, [])
  const c = at(mid, zoom), left = c.x - wide / 2, top = c.y - TALL / 2, tiles = [], most = 2 ** zoom
  for (let x = Math.floor(left / TILE); x * TILE < left + wide; x++) for (let y = Math.floor(top / TILE); y * TILE < top + TALL; y++) if (x >= 0 && y >= 0 && x < most && y < most) tiles.push({ x, y })
  const pan = (dx: number, dy: number) => setMid(m => { const p = at(m, zoom); return whereIs({ x: p.x + dx, y: p.y + dy }, zoom) })
  const closer = (by: number) => setZoom(z => Math.min(18, Math.max(10, z + by)))
  const drag = (e: PointerEvent) => { if (!held.current) return; pan(held.current.x - e.clientX, held.current.y - e.clientY); held.current = { x: e.clientX, y: e.clientY } }
  const drop = () => { held.current = undefined }
  return <div className="pinmap">
    <div className="ground" ref={box} style={{ height: TALL }} tabIndex={0} role="group" aria-label="Map. Drag it, or use the arrow keys, until the pin is on your door"
      onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); held.current = { x: e.clientX, y: e.clientY } }} onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop}
      onKeyDown={e => { const by = { ArrowLeft: [-40, 0], ArrowRight: [40, 0], ArrowUp: [0, -40], ArrowDown: [0, 40] }[e.key]; if (by) { e.preventDefault(); pan(by[0]!, by[1]!) } else if (e.key === '+' || e.key === '=') closer(1); else if (e.key === '-') closer(-1) }}>
      {tiles.map(({ x, y }) => <img key={`${zoom}/${x}/${y}`} src={`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`} alt="" draggable={false} referrerPolicy="origin" style={{ left: x * TILE - left, top: y * TILE - top }} />)}
      <svg className="pin" viewBox="0 0 32 42" aria-hidden="true"><path d="M16 41S3 25 3 15.500a13 13 0 0 1 26 0C29 25 16 41 16 41Z" /><circle cx="16" cy="15.500" r="4.500" /></svg>
    </div>
    <div className="zoom"><button type="button" aria-label="Zoom in" onClick={() => closer(1)}>+</button><button type="button" aria-label="Zoom out" onClick={() => closer(-1)}>−</button></div>
    <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
    <button className="btn main" type="button" disabled={busy} onClick={() => use(mid)}>{busy ? 'Looking up the address' : 'Use this spot'}</button>
  </div>
}

/** Where to deliver: by location, map, search, Google Maps link, a saved address, or just typing. All of them fill the same two fields. */
export function Where({ user }: { user?: User }) {
  const [city, setCity] = useState(user?.city ?? 'Bengaluru'), [address, setAddress] = useState(user?.address ?? ''), [busy, setBusy] = useState(''), [said, setSaid] = useState(''), [bad, setBad] = useState(false)
  // The exact spot, kept for as long as the address still contains the words it came with
  const [spot, setSpot] = useState(user && { lat: user.lat, lng: user.lng, words: user.address })
  const [map, setMap] = useState(false), [text, setText] = useState(''), [places, setPlaces] = useState<Place[]>([]), [label, setLabel] = useState('Home'), [found, setFound] = useState<Spot[]>([])
  const typed = useRef(false), here = useRef(true), turn = useRef(0)
  const fill = (p: Spot) => { setCity(p.city); setAddress(p.address); setSpot({ lat: p.lat, lng: p.lng, words: p.address }) }
  /** One lookup at a time: a newer one makes an older answer void. */
  const find = async (name: string, job: () => Promise<Spot | undefined>, done: string, auto = false) => {
    const mine = ++turn.current
    setBusy(name); setSaid(''); setBad(false); setFound([])
    try {
      const p = await job()
      if (!here.current || mine !== turn.current || (auto && typed.current)) return
      if (!p) return
      fill(p); setSaid(p.address ? done : 'We have the spot, but no street name for it. Type your address below.')
      if (name === 'search') setMap(true)
    } catch (e) { if (here.current && mine === turn.current) { setSaid(e instanceof Error ? say(e) : 'That did not work. Type your address below.'); setBad(!auto) } }
    finally { if (here.current && mine === turn.current) setBusy('') }
  }
  const mine = (auto = false) => find('here', locate, 'Filled in from your location. Add your flat or house number.', auto)
  const lookUp = () => text.trim() && find('search', async () => {
    const t = text.trim()
    const pick = async (words: string) => {
      const now = turn.current, spots = await search(words, city)
      if (here.current && now === turn.current) { setFound(spots); setSaid(spots.length > 1 ? 'Which one do you mean?' : 'Is this the place?') }
      return undefined
    }
    if (!/^https?:/i.test(t)) return pick(t)
    const r = await api<{ lat: number; lng: number } | { name: string }>('POST', '/api/maps-link', { url: t })
    return 'name' in r ? pick(r.name) : describe(r.lat, r.lng)
  }, 'Found it. Check the pin on the map, then add your flat or house number.')
  useEffect(() => {
    here.current = true
    if (user) api<{ places: Place[] }>('GET', '/api/me/places').then(r => here.current && setPlaces(r.places), () => {})
    else void mine(true) // a new account asks straight away
    return () => { here.current = false }
  }, [])
  const kept = spot && address.includes(spot.words) ? spot : undefined
  const centre = { lat: CITIES[city]![0], lng: CITIES[city]![1] }
  const change = (job: Promise<{ places: Place[] }>, done: string) => job.then(r => { setPlaces(r.places); setSaid(done); setBad(false) }, e => { setSaid(say(e)); setBad(true) })
  return <fieldset className="where"><legend>Where should we deliver?</legend>
    {!!places.length && <ul className="saved" aria-label="Saved addresses">{places.map(p => <li key={p.id}>
      <button type="button" className="pick" aria-pressed={address === p.address && city === p.city} onClick={() => { turn.current++; setBusy(''); fill(p); setSaid(`${p.label} is filled in. Save your profile to deliver there.`); setBad(false) }}><b>{p.label}</b><span>{p.address}, {p.city}</span></button>
      <button type="button" className="drop" aria-label={`Remove ${p.label}`} onClick={() => void change(api('DELETE', `/api/me/places/${p.id}`), `${p.label} is removed.`)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg></button></li>)}</ul>}
    <div className="ways">
      <button className="btn" type="button" disabled={!!busy} onClick={() => void mine()}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.500" /><path d="M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3M12 12h.01" /></svg>{busy === 'here' ? 'Finding you' : 'Use my location'}</button>
      <button className="btn" type="button" aria-expanded={map} onClick={() => setMap(!map)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.500S5 14.500 5 9.500a7 7 0 0 1 14 0c0 5-7 12-7 12ZM12 9.500h.01" /></svg>{map ? 'Close the map' : 'Choose on the map'}</button></div>
    <div className="lookup"><label className="field">Search, or paste a Google Maps link<input value={text} maxLength={2000} placeholder="Street, area or link" autoComplete="off" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void lookUp() } }} /></label>
      <button className="btn" type="button" disabled={!!busy || !text.trim()} onClick={() => void lookUp()}>{busy === 'search' ? 'Finding' : 'Find'}</button></div>
    <p className={bad ? 'err' : 'usage'} role="status">{said}</p>
    {!!found.length && <ul className="saved" aria-label="Places found">{found.map(p => <li key={p.address}><button type="button" className="pick" onClick={() => { fill(p); setFound([]); setMap(true); setSaid('Check the pin on the map, then add your flat or house number.') }}><b>{p.address.split(', ')[0]}</b><span>{[...p.address.split(', ').slice(1), p.city].join(', ')}</span></button></li>)}</ul>}
    {map && <PinMap key={`${(kept ?? centre).lat},${(kept ?? centre).lng}`} start={kept ?? centre} busy={busy === 'map'} use={p => void find('map', () => describe(p.lat, p.lng), 'Filled in from the map. Add your flat or house number.')} />}
    <label className="field">City<select name="city" value={city} onChange={e => { typed.current = true; setCity(e.target.value); setSpot(undefined) }}>{Object.keys(CITIES).map(c => <option key={c}>{c}</option>)}</select></label>
    <label className="field">Delivery address<textarea name="address" required minLength={5} maxLength={300} rows={2} value={address} onChange={e => { typed.current = true; setAddress(e.target.value.replace(/\n/g, ' ')) }} autoComplete="street-address" /></label>
    {kept && <><input type="hidden" name="lat" value={kept.lat} /><input type="hidden" name="lng" value={kept.lng} /></>}
    {user && <div className="lookup"><label className="field">Save this address as<input value={label} maxLength={30} list="labels" onChange={e => setLabel(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} /></label><datalist id="labels"><option>Home</option><option>Work</option></datalist>
      <button className="btn" type="button" disabled={!label.trim() || address.trim().length < 5} onClick={() => void change(api('POST', '/api/me/places', { label, city, address: address.trim(), ...(kept && { lat: kept.lat, lng: kept.lng }) }), `Saved as ${label.trim()}.`)}>Save address</button></div>}
  </fieldset>
}
