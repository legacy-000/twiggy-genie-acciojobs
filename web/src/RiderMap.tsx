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

/** A still OpenStreetMap picture of the trip, with the simulated rider moving over it. No map library: it needs a handful of tiles. */
export function RiderMap({ rider, name }: { rider: Rider; name?: string }) {
  let zoom = 16, a = at(rider.from, zoom), b = at(rider.to, zoom)
  while (zoom > 9 && (Math.abs(a.x - b.x) > W - 90 || Math.abs(a.y - b.y) > H - 90)) { zoom--; a = at(rider.from, zoom); b = at(rider.to, zoom) }
  const left = (a.x + b.x - W) / 2, top = (a.y + b.y - H) / 2, now = at(rider, zoom), tiles = []
  for (let x = Math.floor(left / TILE); x * TILE < left + W; x++) for (let y = Math.floor(top / TILE); y * TILE < top + H; y++) tiles.push({ x, y })
  return <figure className="map">
    <div role="img" aria-label={`Map: the simulated rider is about ${rider.distance_km} km away`}>
      {/* OpenStreetMap asks to be told which site is using its map. Only our address is sent, not the page or the user */}
      {tiles.map(({ x, y }) => <img key={`${zoom}/${x}/${y}`} src={`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`} alt="" referrerPolicy="origin" onError={e => { e.currentTarget.style.visibility = 'hidden' }}
        style={{ left: pc(x * TILE - left, W), top: pc(y * TILE - top, H), width: pc(TILE, W) }} />)}
      <svg viewBox={`0 0 ${W} ${H}`}><path d={`M${a.x - left} ${a.y - top}L${b.x - left} ${b.y - top}`} /></svg>
      <b style={{ left: pc(a.x - left, W), top: pc(a.y - top, H) }}>Restaurant</b><b style={{ left: pc(b.x - left, W), top: pc(b.y - top, H) }}>You</b>
      <i style={{ left: pc(now.x - left, W), top: pc(now.y - top, H) }}><svg viewBox="0 0 24 24"><circle cx="6" cy="17" r="3" /><circle cx="18" cy="17" r="3" /><path d="M6 17h6l3-7h-3M15 10l3 7M5 11h5" /></svg></i>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
    </div>
    <figcaption><b>About {rider.distance_km} km away, {rider.minutes_away} min</b> {name ? `${name} has your food. The spot on the map is an estimate, not their real position.` : 'Simulated rider: this is a demo, so the line is straight and nobody is really riding.'}</figcaption>
  </figure>
}
