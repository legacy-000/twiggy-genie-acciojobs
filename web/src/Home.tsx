import { useEffect, useState } from 'react'
import { api, plain, rs, say, type Dish, type Found, type Search, type User } from './api.ts'
import { artFor, Photo, THEME, timeOfDay } from './food.tsx'

interface Props { user: User; add: (d: Dish) => void; open: (restaurantId: string) => void; onScroll: (down: boolean) => void; credits: () => void }

export function Home({ user, add, open, onScroll, credits }: Props) {
  const [all, setAll] = useState<Search>(), [error, setError] = useState(''), [cat, setCat] = useState(''), [pick, setPick] = useState('')
  useEffect(() => { setError(''); api<Search>('GET', '/api/restaurants?limit=50').then(setAll, e => setError(say(e))) }, [user])

  const now = timeOfDay(), lead = cat || now.cuisine
  const places = (all?.restaurants ?? []).filter(r => !cat || r.cuisine === cat)
  const cuisines = Object.keys(THEME).filter(c => all?.restaurants.some(r => r.cuisine === c))
  // One plate per kind of dish, from the best-rated places. The cuisine for this time of day comes first
  const seen = new Set<string>()
  // and the dish in the big photo leads
  const star = THEME[lead]?.shot === 'hero' ? 'mysore' : THEME[lead]?.shot
  const rank = (x: { r: Found; art?: string }) => +(x.r.cuisine === lead) * 4 + +(!!star && x.art === star) * 2 + +!!x.art
  const plates = places.flatMap(r => r.matching_dishes.map(d => ({ d, r, art: artFor(d.name) }))).sort((a, b) => rank(b) - rank(a))
    .filter(x => !seen.has(plain(x.d.name)) && seen.add(plain(x.d.name))).slice(0, 8)
  const main = plates.find(p => p.d.dish_id === pick) ?? plates[0]
  const theme = THEME[main?.r.cuisine ?? lead] ?? THEME['South Indian']!
  const shot = main && (pick || main.r.cuisine !== lead || !theme.shot ? main.art : theme.shot)
  const deals = places.filter(r => r.offer)
  useEffect(() => {
    const s = document.documentElement.style
    s.setProperty('--ground', theme.ground); s.setProperty('--accent', theme.accent)
  }, [theme])

  return <div className="page" onScroll={e => onScroll(e.currentTarget.scrollTop > 30)}>
    <section className="landing" aria-label="Food near you">
      <nav className="cats" aria-label="Food categories">
        {['', ...cuisines].map(c => <button key={c} className="cat" aria-pressed={cat === c} onClick={() => { setCat(c); setPick('') }}>
          {THEME[c]?.shot && <i><Photo art={THEME[c].shot === 'hero' ? 'mysore' : THEME[c].shot} /></i>}<span style={c && !THEME[c]?.shot ? { paddingLeft: 11 } : undefined}>{c || 'For you now'}</span></button>)}
      </nav>
      <div className="hero">
        {shot && <div className="shot" key={shot}><Photo art={shot} /></div>}
        {!shot && main && <div className="drawn" aria-hidden="true"><Photo name={main.d.name} /></div>}
        {shot && <div className="vapour" aria-hidden="true"><i /><i /><i /></div>}
        <h2>{pick && main ? plain(main.d.name) : cat || (main && main.r.cuisine !== now.cuisine) ? theme.head : now.greeting}</h2>
        {error ? <p role="alert">{error}</p> : !all ? <p>Finding what’s open near you</p>
          : main ? <p>{pick ? `From ${main.r.name}, rated ${main.r.rating}` : theme.line}. At your door in about {main.d.eta_minutes} minutes.</p>
            : <p>Nothing here suits your diet and allergies right now. Try another category.</p>}
        {main && <div className="cta"><button className="btn gold" onClick={() => add(main.d)}>Order {plain(main.d.name)}, {rs(main.d.price)}</button></div>}
        <div className="plates" role="group" aria-label="More dishes">{plates.map(({ d, art }) =>
          <button key={d.dish_id} className="plate" aria-pressed={d === main?.d} onClick={() => setPick(d.dish_id)}>
            {art ? <i><Photo art={art} /></i> : <Photo name={d.name} />}<b>{plain(d.name)}</b>{rs(d.price)}</button>)}</div>
      </div>
      {!!deals.length && <section className="shelf"><h3>{cat ? 'On offer today' : 'Offers near you'}</h3><p>Taken off your total by itself. No codes.</p>
        <ul className="offers">{deals.map(r => { const [big, rest] = r.offer!.split(' from '); return <li key={r.restaurant_id}>
          <button className="offer" onClick={() => open(r.restaurant_id)}><Photo art={artOf(r)} name={r.cuisine} /><span className="big">{big}</span>
            <span className="info"><b>{r.name}</b><span>{r.cuisine}, rated {r.rating}</span><span>From {rest}</span></span></button></li> })}</ul></section>}
      {!!places.length && <section className="shelf"><h3>{cat ? 'Places near you' : `Popular in ${user.city}`}</h3><p>Open now, highest rated first.{all && !!all.hidden_for_safety.dishes && ` ${all.hidden_for_safety.dishes.toLocaleString('en-IN')} dishes are hidden for you: ${all.hidden_for_safety.reasons.join(', ')}.`}</p>
        <ul className="spots">{places.slice(0, 12).map(r => <li key={r.restaurant_id}><button className="spot" onClick={() => open(r.restaurant_id)}>
          <span className="thumb"><Photo art={artOf(r)} name={r.cuisine} /></span>
          <span className="what"><b>{r.name}</b><span>{r.cuisine}, about {r.eta_minutes} min</span>{r.offer && <em>{r.offer}</em>}</span>
          <span className="rate">{r.rating}<small>rated</small></span></button></li>)}</ul></section>}
    </section>
    <p className="sample">Restaurants and offers are samples, and no real food is sent. Photos show the kind of dish. <button className="credit" onClick={credits}>Photo credits</button></p>
  </div>
}
const artOf = (r: Found) => r.matching_dishes.map(d => artFor(d.name)).find(Boolean)
