import { useState } from 'react'
import { api, say, type User } from './api.ts'
import { Photo } from './food.tsx'
import { GoogleButton } from './Google.tsx'
import { Where } from './Where.tsx'

const DIETS = [['veg', 'Vegetarian'], ['eggetarian', 'Vegetarian and egg'], ['nonveg', 'Everything'], ['jain', 'Jain']] as const
export const dietName = (d: string) => DIETS.find(x => x[0] === d)?.[1] ?? d
const ALLERGENS = [['peanut', 'Peanut'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'], ['egg', 'Egg'], ['shellfish', 'Shellfish']] as const
export const allergenName = (a: string) => ALLERGENS.find(x => x[0] === a)?.[1].toLowerCase() ?? a

/** Diet and allergies: also all that a friend joining a group order is asked. */
export function Avoid({ user }: { user?: User }) {
  const [allergens, set] = useState(user?.allergens ?? [])
  return <>
    <label className="field">What do you eat?<select name="diet" defaultValue={user?.diet ?? 'veg'}>{DIETS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
    <fieldset><legend style={{ fontSize: 18, fontWeight: 400 }}>Allergies</legend><div className="issues">{ALLERGENS.map(([k, t]) => <label key={k}>
      <input className="sr" type="checkbox" name="allergens" value={k} checked={allergens.includes(k)} onChange={() => set(x => (x.includes(k) ? x.filter(y => y !== k) : [...x, k]))} />{t}</label>)}</div></fieldset></>
}

function Food({ user }: { user?: User }) {
  return <><Avoid user={user} />
    <label className="field">Budget per order, ₹<input name="budget" type="number" min={1} max={100000} placeholder="No limit" defaultValue={user?.budget ?? ''} /></label>
    <Where user={user} /></>
}
const read = (form: HTMLFormElement) => {
  const f = new FormData(form), spot = f.has('lat') ? { lat: Number(f.get('lat')), lng: Number(f.get('lng')) } : {}
  return { diet: f.get('diet'), allergens: f.getAll('allergens'), city: f.get('city'), address: String(f.get('address')).trim(), budget: f.get('budget') ? Number(f.get('budget')) : null, ...spot }
}

export function SignIn({ done }: { done: (u: User) => void }) {
  const [google, setGoogle] = useState<{ credential: string; email: string; name: string; replaces?: boolean }>(), [joining, setJoining] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async (form: HTMLFormElement) => {
    const f = new FormData(form), login = { email: f.get('email'), password: f.get('password') }
    setBusy(true); setError('')
    try { if (google) return done((await api<{ user: User }>('POST', '/api/auth/google', { credential: google.credential, replace: google.replaces, profile: { name: f.get('name'), ...read(form) } })).user); done((await api<{ user: User }>('POST', joining ? '/api/auth/signup' : '/api/auth/login', joining ? { ...login, name: f.get('name'), ...read(form) } : login)).user) }
    catch (e) { setError(say(e)); setBusy(false) }
  }
  const withGoogle = async (credential: string) => {
    setError('')
    try {
      const r = await api<{ user?: User; email: string; name: string; replaces?: boolean }>('POST', '/api/auth/google', { credential })
      if (r.user) done(r.user); else { setGoogle({ credential, email: r.email, name: r.name, replaces: r.replaces }); setJoining(true) }
    } catch (e) { setError(say(e)) }
  }
  return <main className="gate"><div className="shot"><Photo art="hero" /></div>
    <div className="pitch"><h1>Hungry? Just say so.</h1><p>Genie knows your diet and allergies, finds the dish, and orders only when you say yes.</p></div>
    <form onSubmit={e => { e.preventDefault(); void submit(e.currentTarget) }}><h2>{joining ? 'Create your account' : 'Log in to Twiggy'}</h2>
      {google ? <><p>Signing up as {google.email} with Google.</p>{google.replaces && <p className="warn">This email already has a Twiggy account with a password. If you know the password, choose “I already have an account” to keep your orders. If not, carry on: you get a new account, and the old password stops working.</p>}</> : <GoogleButton done={c => void withGoogle(c)} />}
      {joining && <label className="field">Your name<input name="name" maxLength={80} autoComplete="name" defaultValue={google?.name} /></label>}
      {!google && <>
      <label className="field">Email<input name="email" type="email" required autoComplete="email" /></label>
      <label className="field">Password<input name="password" type="password" required minLength={joining ? 8 : 1} autoComplete={joining ? 'new-password' : 'current-password'} placeholder={joining ? 'At least 8 characters' : ''} /></label></>}
      {joining && <Food />}
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn main" disabled={busy}>{joining ? 'Create account' : 'Log in'}</button>
      <button className="link" type="button" onClick={() => { setGoogle(undefined); setJoining(!joining); setError('') }}>{joining ? 'I already have an account' : 'I’m new here'}</button><p><a href="/?partner">For restaurants and riders</a></p></form></main>
}

export function Profile({ user, saved, close, logOut }: { user: User; saved: (u: User) => void; close: () => void; logOut: () => void }) {
  const [error, setError] = useState(''), [token, setToken] = useState('')
  const attempt = (work: () => Promise<void>) => { setError(''); work().catch(e => setError(say(e))) }
  return <><header><h2>Your food profile</h2><button className="btn" onClick={close}>Close</button></header>
    <form onSubmit={e => { e.preventDefault(); const change = read(e.currentTarget); attempt(async () => saved((await api<{ user: User }>('PATCH', '/api/me', change)).user)) }}>
      <Food user={user} />{error && <p className="err" role="alert">{error}</p>}<button className="btn main">Save profile</button></form>
    <h2 style={{ marginTop: 30 }}>Use your own assistant</h2><p>Claude, Cursor and other MCP apps can order for you, with the same safety checks.</p>
    {token ? <p>Server address<code className="token">{location.origin}/mcp</code>Token, shown only once<code className="token">{token}</code></p>
      : <button className="btn" onClick={() => attempt(async () => setToken((await api<{ token: string }>('POST', '/api/me/mcp-token')).token))}>Create a token</button>}
    <p style={{ marginTop: 26 }}><button className="link" onClick={logOut}>Log out</button></p></>
}
