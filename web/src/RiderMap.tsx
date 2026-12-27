import type { Rider } from './api.ts'

export const TILE = 256
const W = 352, H = 220
/** Where a place falls on the whole-world map at this zoom, in pixels. */
export const at = (p: { lat: number; lng: number }, zoom: number) => {
  const world = TILE * 2 ** zoom, s = Math.sin((p.lat * Math.PI) / 180)
  return { x: ((p.lng + 180) / 360) * world, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world }
}
/** The other way round: the place at a pixel. */
export const whereIs = (p: { x: number; y: number }, zoom: number) => {
  const world = TILE * 2 ** zoom
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * p.y) / world))) * 180) / Math.PI, lng: (p.x / world) * 360 - 180 }
}
const pc = (n: number, of: number) => `${(n / of) * 100}%`

/** A still OpenStreetMap picture of the trip, with the rider moving over it: their phone's real position if shared, an estimate if not. No map library: it needs a handful of tiles. */
export function RiderMap({ rider, name }: { rider: Rider; name?: string }) {
  const spots = [rider.simulated ? rider.from : rider, rider.to] // with a real rider the map closes in as they get nearer
  let zoom = 17, x0 = 0, x1 = 0, y0 = 0, y1 = 0
  do { zoom--; const p = spots.map(s => at(s, zoom)), xs = p.map(s => s.x), ys = p.map(s => s.y); x0 = Math.min(...xs); x1 = Math.max(...xs); y0 = Math.min(...ys); y1 = Math.max(...ys) } while (zoom > 7 && (x1 - x0 > W - 90 || y1 - y0 > H - 90))
  const a = at(rider.from, zoom), b = at(rider.to, zoom), now = at(rider, zoom), left = (x0 + x1 - W) / 2, top = (y0 + y1 - H) / 2, tiles = []
  const start = rider.simulated ? a : now, old = rider.seen_minutes_ago ?? 0
  for (let x = Math.floor(left / TILE); x * TILE < left + W; x++) for (let y = Math.floor(top / TILE); y * TILE < top + H; y++) tiles.push({ x, y })
  return <figure className="map">
    <div role="img" aria-label={`Map: the ${rider.simulated ? 'simulated ' : ''}rider is about ${rider.distance_km} km away`}>
      {/* OpenStreetMap asks to be told which site is using its map. Only our address is sent, not the page or the user */}
      {tiles.map(({ x, y }) => <img key={`${zoom}/${x}/${y}`} src={`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`} alt="" referrerPolicy="origin" onError={e => { e.currentTarget.style.visibility = 'hidden' }}
        style={{ left: pc(x * TILE - left, W), top: pc(y * TILE - top, H), width: pc(TILE, W) }} />)}
      <svg viewBox={`0 0 ${W} ${H}`}><path d={`M${start.x - left} ${start.y - top}L${b.x - left} ${b.y - top}`} /></svg>
      <b style={{ left: pc(a.x - left, W), top: pc(a.y - top, H) }}>Restaurant</b><b style={{ left: pc(b.x - left, W), top: pc(b.y - top, H) }}>You</b>
      <i key={zoom} style={{ left: pc(now.x - left, W), top: pc(now.y - top, H) }}><svg viewBox="0 0 24 24"><circle cx="6" cy="17" r="3" /><circle cx="18" cy="17" r="3" /><path d="M6 17h6l3-7h-3M15 10l3 7M5 11h5" /></svg></i>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
    </div>
    <figcaption><b>About {rider.distance_km} km away, {rider.minutes_away} min</b> {!rider.simulated ? old ? `${name ?? 'Your rider'} was here ${old} min ago. Their phone has lost its signal.` : `Live: this is where ${name ?? 'your rider'} is now.` : name ? `${name} has your food. The spot on the map is an estimate, not their real position.` : 'Simulated rider: this is a demo, so the line is straight and nobody is really riding.'}</figcaption>
  </figure>
}
