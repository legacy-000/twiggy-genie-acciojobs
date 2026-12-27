import { useEffect, useRef } from 'react'
import { api } from './api.ts'

let ready: Promise<any> | undefined
/** Google's own script, loaded only when the server has a client id. */
const load = () => (ready ??= api<{ google_client_id: string | null }>('GET', '/api/config').then(c => c.google_client_id && new Promise((ok, no) => {
  const s = document.createElement('script')
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onerror = no
  s.onload = () => { const id = (window as any).google.accounts.id; id.initialize({ client_id: c.google_client_id, callback: (r: { credential: string }) => listener?.(r.credential) }); ok(id) }
  document.head.append(s)
})))
let listener: ((credential: string) => void) | undefined

/** Shows nothing when Google login is not set up. */
export function GoogleButton({ done }: { done: (credential: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  listener = done
  useEffect(() => { load().then(id => { if (id && box.current) id.renderButton(box.current, { theme: 'filled_black', size: 'large', text: 'continue_with', width: Math.min(400, box.current.clientWidth) }) }, () => {}) }, [])
  return <><div className="google" ref={box} /><p className="or">or use your email</p></>
}
