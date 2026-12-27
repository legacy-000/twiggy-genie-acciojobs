import { useEffect, useState } from 'react'
import { api, say, type User } from './api.ts'
import { Photo } from './food.tsx'

/** An assistant asked for access. The user decides here, on our own page, and is then sent back. */
export function Connect({ id, user }: { id: string; user: User }) {
  const [who, setWho] = useState<{ name: string; goes_to: string }>(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { api<{ name: string; goes_to: string }>('GET', `/api/oauth/${id}`).then(setWho, e => setError(say(e))) }, [id])
  const answer = async (allow: boolean) => {
    setBusy(true); setError('')
    try { location.assign((await api<{ redirect: string }>('POST', `/api/oauth/${id}`, { allow })).redirect) } catch (e) { setError(say(e)); setBusy(false) }
  }
  return <main className="gate"><div className="shot"><Photo art="hero" /></div>
    <div className="pitch"><h1>Connect your assistant.</h1><p>It uses your diet, allergies and address, and Twiggy still checks every dish.</p></div>
    <form onSubmit={e => { e.preventDefault(); void answer(true) }}>
      {who && <><h2>Let {who.name} order for you?</h2><p style={{ marginTop: 14 }}>You are logged in as {user.email}. Access is sent to <b>{who.goes_to}</b> and lasts 30 days.</p>
        <p style={{ marginTop: 10 }}>It can see your orders, fill your cart, and place or cancel orders. Continue only if you started this yourself.</p>
        <button className="btn main" disabled={busy}>Allow</button><button className="link" type="button" disabled={busy} onClick={() => void answer(false)}>Don’t allow</button></>}
      {error && <p className="err" role="alert">{error}</p>}</form></main>
}
