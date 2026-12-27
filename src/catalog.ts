import type { Sql } from './db.ts'
import { problems, type Eater, type SafetyFacts } from './safety.ts'

export interface Restaurant { id: string; name: string; city: string; cuisine: string; lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number }
export interface Dish extends SafetyFacts { id: string; restaurant_id: string; name: string; spice_level: number; price: number; prep_minutes: number; rating: number
  /** Added by the restaurant, not from the dataset. */
  added?: boolean; removed?: boolean }
export interface Offer { restaurant_id: string; percent: number; min_subtotal: number; max_discount: number; /** null covers the whole menu */ dish_ids: string[] | null }
export interface Place { city: string; lat: number; lng: number }

export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 }, Mumbai: { lat: 19.076, lng: 72.8777 }, Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 }, Chennai: { lat: 13.0827, lng: 80.2707 }, Pune: { lat: 18.5204, lng: 73.8567 },
}
export function readCity(input: string): string | undefined {
  const c = input.trim().toLowerCase()
  const known: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai' }
  return known[c] ?? Object.keys(CITIES).find(k => k.toLowerCase() === c)
}

/** City riders average about 20 km/h, so 3 minutes per kilometre in a straight line. */
const MINUTES_PER_KM = 3
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}
export const travelMinutes = (from: { lat: number; lng: number }, to: { lat: number; lng: number }) => Math.ceil(distanceKm(from, to) * MINUTES_PER_KM)

export const offerDiscount = (offer: Offer | undefined, subtotal: number) =>
  offer && subtotal >= offer.min_subtotal ? Math.min(offer.max_discount, Math.floor((subtotal * offer.percent) / 100)) : 0

export interface SearchFilters {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_spice?: number; max_spice?: number
  min_rating?: number; max_eta_minutes?: number; include_closed?: boolean; sort?: 'rating' | 'eta' | 'price'; limit?: number
}

const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(w => (w.length > 3 ? w.replace(/s$/, '') : w))

/**
 * Restaurants and dishes, held in memory. The dataset never changes; a restaurant's own dishes are added through add().
 * Restaurant descriptions are deliberately not loaded. They hold nothing beyond cuisine and city except
 * planted instructions, so no assistant is ever shown one.
 */
const NOT_FOOD = new Set('spicy mild food meal dish dishes lunch dinner breakfast snack snacks light something anything nice good best tasty top rated popular cheap quick fast order veg vegetarian nonveg jain restaurant restaurants near nearby me a an the some for with without no free gluten dairy peanut nut soy allergy allergen in and or'.split(' '))

export class Catalog {
  readonly restaurants = new Map<string, Restaurant>()
  readonly dishes = new Map<string, Dish>()
  readonly menus = new Map<string, Dish[]>()
  readonly offers = new Map<string, Offer>()
  private readonly vocabulary = new Set<string>()
  /** Words that name food, as opposed to words that only appear in restaurant names. */
  private readonly foodWords = new Set<string>()
  /** Words only known from added dishes. */
  private readonly addedWords = new Set<string>()

  static async load(sql: Sql): Promise<Catalog> {
    const c = new Catalog()
    const r = await sql.query<Restaurant>('SELECT id,name,city,cuisine,lat,lng,rating,open_hours,is_open,price_band FROM restaurants ORDER BY id')
    const d = await sql.query<Dish>('SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating,added,removed_at IS NOT NULL AS removed FROM dishes ORDER BY id')
    const o = await sql.query<Offer>('SELECT restaurant_id,percent,min_subtotal,max_discount,dish_ids FROM offers')
    for (const x of r.rows) { c.restaurants.set(x.id, x); c.menus.set(x.id, []); words(`${x.name} ${x.cuisine}`).forEach(w => c.vocabulary.add(w)); words(x.cuisine).forEach(w => c.foodWords.add(w)) }
    for (const x of d.rows) { if (x.added) { c.add(x); continue } c.dishes.set(x.id, x); c.menus.get(x.restaurant_id)!.push(x); words(x.name).forEach(w => { c.vocabulary.add(w); c.foodWords.add(w) }) }
    for (const x of o.rows) c.offers.set(x.restaurant_id, x)
    return c
  }

  add(d: Dish) { this.dishes.set(d.id, d); this.menus.get(d.restaurant_id)!.push(d); if (!d.removed) words(d.name).forEach(w => this.addedWords.add(w)) }
  /** extras: include dishes that restaurants added. Automated test accounts get the dataset alone. */
  menu(restaurantId: string, extras: boolean) { return this.menus.get(restaurantId)!.filter(d => !d.removed && (extras || !d.added)) }

  /** Only safe dishes are returned. Dishes that fit the request but not the user are counted, so the agent can explain. */
  search(f: SearchFilters, eater: Eater, to: Place, extras = false) {
    const raw = words(f.query ?? '')
    // "spicy" and "mild" are filters, whichever field the assistant put them in; "something nice" names no food at all
    if (raw.includes('spicy')) f = { ...f, min_spice: f.min_spice ?? 3 }
    if (raw.includes('mild')) f = { ...f, max_spice: f.max_spice ?? 1 }
    // "food" alone would otherwise find only the cuisine called Street Food
    const asked = raw.filter(w => !NOT_FOOD.has(w) || (w === 'food' && raw.includes('street')))
    const known = (w: string) => this.vocabulary.has(w) || (extras && this.addedWords.has(w)), wanted = asked.filter(known), ignored = asked.filter(w => !known(w))
    const nothingKnown = asked.length > 0 && wanted.length === 0
    const hidden = new Map<string, number>()
    let hiddenDishes = 0
    const found = []
    for (const r of nothingKnown ? [] : this.restaurants.values()) {
      if (r.city !== to.city || (!r.is_open && !f.include_closed)) continue
      if (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) continue
      if (f.min_rating && r.rating < f.min_rating) continue
      const travel = travelMinutes(r, to), brand = words(r.name), cuisine = words(r.cuisine)
      const matches = []
      for (const d of this.menu(r.id, extras)) {
        const name = words(d.name), rest = wanted.filter(w => !name.includes(w) && !cuisine.includes(w))
        // Leftover words may name the restaurant, but one food word is not enough: a kathi roll from "Biryani Hub" is not a biryani
        if (rest.length && !(rest.every(w => brand.includes(w)) && (rest.length > 1 || !this.foodWords.has(rest[0]!)))) continue
        if (f.max_price && d.price > f.max_price) continue
        if (f.veg_only && d.veg_type !== 'veg') continue
        if (f.min_spice !== undefined && d.spice_level < f.min_spice) continue
        if (f.max_spice !== undefined && d.spice_level > f.max_spice) continue
        if (f.max_eta_minutes && d.prep_minutes + travel > f.max_eta_minutes) continue
        const why = problems(d, eater)
        if (why.length) { hiddenDishes++; why.forEach(w => hidden.set(w, (hidden.get(w) ?? 0) + 1)); continue }
        matches.push(d)
      }
      if (!matches.length) continue
      matches.sort((a, b) => f.sort === 'price' ? a.price - b.price : f.sort === 'eta' ? a.prep_minutes - b.prep_minutes : b.rating - a.rating || a.price - b.price)
      found.push({ restaurant: r, travel, km: distanceKm(r, to), matches, eta: travel + Math.min(...matches.map(d => d.prep_minutes)) })
    }
    found.sort((a, b) => f.sort === 'price' ? a.matches[0]!.price - b.matches[0]!.price
      : f.sort === 'eta' ? a.eta - b.eta : b.restaurant.rating - a.restaurant.rating || a.eta - b.eta)
    return { total: found.length, results: found.slice(0, f.limit ?? 5), ignored, hiddenDishes, hiddenReasons: [...hidden.keys()].sort(), similar: found.length ? [] : this.similar(asked, to.city) }
  }

  /** When nothing matched: restaurants in this city whose names share the most words with the query, closed ones included. */
  private similar(asked: string[], city: string) {
    return [...this.restaurants.values()].filter(r => r.city === city)
      .map(r => ({ r, shared: words(r.name).filter(w => asked.includes(w)).reduce((n, w) => n + (/^\d+$/.test(w) ? 2 : 1), 0) })) // the number is the unique part
      .filter(x => x.shared > 0).sort((a, b) => b.shared - a.shared || b.r.rating - a.r.rating).slice(0, 3).map(x => x.r)
  }
}
