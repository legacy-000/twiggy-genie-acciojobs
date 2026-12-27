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

/** Asks the browser where the person is. The browser asks them first. */
export async function locate(): Promise<Spot> {
  if (!navigator.geolocation) throw new Error('This browser cannot share a location. Type your address below.')
  const { coords } = await new Promise<GeolocationPosition>((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 }))
    .catch((e: GeolocationPositionError) => { throw new Error(e.code === 1 ? 'Location is off for this site. Type your address below, or allow it in your browser and try again.' : 'We could not find where you are. Type your address below.') })
  const lat = Number(coords.latitude.toFixed(5)), lng = Number(coords.longitude.toFixed(5)), city = cityAt(lat, lng)
  if (!city) throw new Error(`You are outside our delivery area. Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`)
  const address = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=en&lat=${lat}&lon=${lng}`, { signal: AbortSignal.timeout(8000) })
    .then(async r => (r.ok ? shortAddress((await r.json()).address) : ''), () => '')
  return { city, address, lat, lng }
}
