import { z } from 'zod'
import { point, ProfileFields } from './auth.ts'
import type { User } from './commerce.ts'
import type { Db } from './db.ts'
import { AppError } from './errors.ts'

const MOST = 10
export const NewPlace = z.object({ label: z.string().trim().min(1).max(30), city: ProfileFields.city, address: ProfileFields.address, lat: ProfileFields.lat.optional(), lng: ProfileFields.lng.optional() })
export interface Place { id: number; label: string; city: string; address: string; lat: number; lng: number }

/** A person's saved addresses. Orders never read these: choosing one copies it into the profile. */
export class Places {
  constructor(private readonly db: Db) {}

  async list(user: User) {
    return (await this.db.query<Place>('SELECT id,label,city,address,lat,lng FROM places WHERE user_id=$1 ORDER BY id', [user.id])).rows
  }
  /** Saving under a name that is already used replaces that address. */
  async save(user: User, p: z.output<typeof NewPlace>) {
    const now = await this.list(user), spot = point(p.city, p.lat, p.lng)
    if (now.length >= MOST && !now.some(x => x.label === p.label)) throw new AppError('too_many_places', `You can save ${MOST} addresses. Remove one first.`, 409)
    await this.db.query('INSERT INTO places (user_id,label,city,address,lat,lng) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id,label) DO UPDATE SET city=$3,address=$4,lat=$5,lng=$6',
      [user.id, p.label, p.city, p.address, spot.lat, spot.lng])
    return this.list(user)
  }
  async remove(user: User, id: number) {
    await this.db.query('DELETE FROM places WHERE id=$1 AND user_id=$2', [id, user.id])
    return this.list(user)
  }
}

/** The map position of an address someone said, or nothing. House numbers confuse the search, so the front is dropped once if needed. */
export async function findSpot(address: string, city: string, get: typeof fetch = fetch): Promise<{ lat: number; lng: number } | undefined> {
  const parts = address.split(',').map(p => p.trim()).filter(Boolean)
  for (const text of new Set([parts.join(', '), parts.slice(1).join(', ')])) {
    if (!text) continue
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(`${text}, ${city}`)}`
    try {
      const r = await get(url, { headers: { 'User-Agent': 'twiggy-genie/1.0' }, signal: AbortSignal.timeout(3000) })
      const [hit] = r.ok ? await r.json() as { lat: string; lon: string }[] : []
      if (hit) return point(city, Number(Number(hit.lat).toFixed(5)), Number(Number(hit.lon).toFixed(5)))
    } catch { return } // no answer, or a place outside the city: the city centre will do
  }
}

const SHORT = new Set(['maps.app.goo.gl', 'goo.gl']), GOOGLE = /^(www\.|maps\.)?google\.(com|co\.in)$/
const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)'
type Found = { lat: number; lng: number } | { name: string }

/** Reads the spot out of a full Google Maps address, without opening it. The pin wins over the middle of the screen. */
export function readMapsUrl(url: URL): Found | undefined {
  if (!GOOGLE.test(url.hostname)) return
  let path = url.pathname
  try { path = decodeURIComponent(path) } catch { /* use it as it is */ }
  const q = ['q', 'query', 'destination', 'll'].map(k => url.searchParams.get(k)).filter(v => v !== null)
  const pair = (s: string, before: string, between: string) => {
    const m = new RegExp(before + NUM + between + NUM).exec(s)
    return m && Math.abs(+m[1]!) <= 90 && Math.abs(+m[2]!) <= 180 ? { lat: +m[1]!, lng: +m[2]! } : undefined
  }
  const spot = pair(path, '!3d', '!4d') ?? q.map(v => pair(v, '^(?:loc:)?\\s*', '\\s*,\\s*')).find(Boolean) ?? pair(path, '/(?:search|place|dir/)/?', ',[+\\s]*') ?? pair(path, '@', ',')
  if (spot) return spot
  const name = (/\/place\/([^/]+)/.exec(path)?.[1] ?? q[0] ?? '').replace(/\+/g, ' ').trim().slice(0, 200)
  return name ? { name } : undefined
}

/**
 * Finds the spot behind a pasted link. A short link has to be followed, so only Google's own two short-link hosts are ever
 * contacted, one step at a time, and what they send back is read as an address, never opened as a page.
 */
export async function readMapsLink(text: string, get: typeof fetch = fetch): Promise<Found> {
  const bad = () => new AppError('bad_maps_link', 'That is not a Google Maps link we can read. In Google Maps, tap Share, then Copy link.')
  let url: URL
  try { url = new URL(text.trim()) } catch { throw bad() }
  for (let hop = 0; hop < 4 && url.protocol === 'https:' && !url.port && SHORT.has(url.hostname); hop++) {
    const to = await get(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).then(r => { void r.body?.cancel(); return r.headers.get('location') }, () => { throw new AppError('maps_unreachable', 'Google Maps did not answer. Try again, or choose the spot on the map.', 502) })
    if (!to) throw bad()
    try { url = new URL(to, url) } catch { throw bad() }
  }
  const found = readMapsUrl(url)
  if (!found) throw bad()
  return found
}
