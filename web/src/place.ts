/** Where we deliver. The same centres and 60 km limit as the server. */
export const CITIES: Record<string, [number, number]> = { Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777], Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567] }

const km = (a: [number, number], b: [number, number]) => {
  const rad = Math.PI / 180, h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}
export const cityAt = (lat: number, lng: number) => Object.keys(CITIES).find(c => km(CITIES[c]!, [lat, lng]) < 60)

/** A short address from OpenStreetMap's answer: the street, the area and the postcode. */
export const shortAddress = (a: Record<string, string> = {}) =>
  [...new Set([[a.house_number, a.road].filter(Boolean).join(' '), a.neighbourhood ?? a.quarter, a.suburb ?? a.village, a.postcode])].filter(Boolean).join(', ').slice(0, 200)

export interface Spot { city: string; address: string; lat: number; lng: number }

const osm = async (path: string) => {
  const r = await fetch(`https://nominatim.openstreetmap.org/${path}&format=jsonv2&addressdetails=1&accept-language=en`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error()
  return r.json()
}
const inCity = (lat: number, lng: number) => {
  const city = cityAt(lat, lng)
  if (!city) throw new Error(`That is outside our delivery area. Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`)
  return city
}

/** The city and street address of a spot. Without a street name the spot is still good. */
export async function describe(latitude: number, longitude: number): Promise<Spot> {
  const lat = Number(latitude.toFixed(5)), lng = Number(longitude.toFixed(5)), city = inCity(lat, lng)
  return { city, address: await osm(`reverse?zoom=18&lat=${lat}&lon=${lng}`).then(r => shortAddress(r.address), () => ''), lat, lng }
}

/** Up to four places with this name, near the chosen city first. The person picks: the first match is often not the one they mean. Only runs when asked, never while typing. */
export async function search(text: string, near: string): Promise<Spot[]> {
  const [y, x] = CITIES[near]!
  const hits: any[] = await osm(`search?limit=6&countrycodes=in&viewbox=${x - 0.4},${y + 0.4},${x + 0.4},${y - 0.4}&q=${encodeURIComponent(text)}`).catch(() => { throw new Error('The map search did not answer. Try again, or type your address below.') })
  const spots = hits.flatMap(h => {
    const lat = Number(Number(h.lat).toFixed(5)), lng = Number(Number(h.lon).toFixed(5)), city = cityAt(lat, lng), street = shortAddress(h.address)
    return city ? [{ city, address: h.name && !street.startsWith(h.name) ? `${h.name}, ${street}` : street, lat, lng }] : []
  }).filter((s, i, all) => s.address && all.findIndex(x => x.address === s.address) === i).slice(0, 4)
  if (!spots.length) throw new Error('We could not find that place where we deliver. Try the street and area, or choose it on the map.')
  return spots
}

/** Asking Genie to deliver to where they are now, in English, Hinglish or Hindi. */
export const meansHere = (text: string) => /\b(current|present|my|meri|mera|live) (exact )?(location|position)\b|\bwhere i am\b|\bi am here\b|\b(yahin|yahan) (par |pe )?(bhej|deliver|mangwa)|(करंट|मेरी|मौजूदा) (लोकेशन|जगह)/iu.test(text)

/** Asks the browser where the person is. The browser asks them first. */
export async function locate(): Promise<Spot> {
  if (!navigator.geolocation) throw new Error('This browser cannot share a location. Type your address below.')
  const { coords } = await new Promise<GeolocationPosition>((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 }))
    .catch((e: GeolocationPositionError) => { throw new Error(e.code === 1 ? 'Location is off for this site. Allow it in your browser, or use one of the other ways below.' : 'We could not find where you are. Use one of the other ways below.') })
  return describe(coords.latitude, coords.longitude)
}
