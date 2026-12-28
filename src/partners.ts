import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkPassword, DEMO, DUMMY, hashPassword, point, ProfileFields, sha } from './auth.ts'
import type { Commerce, OrderRow } from './commerce.ts'
import { CITIES, distanceKm } from './catalog.ts'
import type { Db } from './db.ts'
import { homeOf, NEARBY_KM, reach } from './deliveries.ts'
import { AppError } from './errors.ts'
import type { GoogleUser } from './google.ts'

const who = { name: z.string().trim().min(1).max(60), email: z.email().max(200).transform(e => e.toLowerCase()), password: z.string().min(8).max(200) }
export const RegisterRestaurant = z.object({ ...who, restaurant_id: z.string().max(10) })
export const RiderArea = z.object({ city: ProfileFields.city, lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional() })
type Area = z.output<typeof RiderArea>
/** A rider gives the area they work in, or the code of a restaurant they work for. */
export const RegisterRider = RiderArea.partial().extend({ ...who, code: z.string().trim().max(40).optional() })
export const GoogleStaff = RiderArea.partial().extend({ name: z.string().trim().max(60).default(''), restaurant_id: z.string().max(10).optional(), code: z.string().trim().max(40).optional() })
interface Person { name: string; email: string; password?: string; sub?: string }
export interface Staff { id: string; name: string; email: string; role: 'manager' | 'rider'; restaurant_id: string | null; city: string | null; lat: number | null; lng: number | null }
/** Someone at a restaurant, not a rider who works alone. */
export type Member = Staff & { restaurant_id: string }
export type Login = Staff | (Omit<Staff, 'role' | 'restaurant_id'> & { role: 'admin'; restaurant_id: null })
const COLUMNS = 'id,name,email,role,restaurant_id,city,lat,lng', DAYS = 14

/**
 * The restaurant's side: a manager sees the orders customers place there and gives them to riders.
 * Anyone can register here and nobody checks that they own the restaurant, so no screen ever shows
 * a customer's surname, email or allergies, and only the rider carrying the food sees the address. The simulator still moves orders along.
 */
export class Partners {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  /** Restaurants that nobody manages yet. */
  async free(query: string) {
    const { rows } = await this.db.query<{ restaurant_id: string }>("SELECT restaurant_id FROM staff WHERE role='manager'")
    const taken = new Set(rows.map(r => r.restaurant_id)), q = query.trim().toLowerCase()
    return { restaurants: [...this.commerce.catalog.restaurants.values()].filter(r => !taken.has(r.id) && `${r.name} ${r.city}`.toLowerCase().includes(q)).slice(0, 20).map(r => ({ restaurant_id: r.id, name: r.name, city: r.city })) }
  }

  async registerRestaurant(p: Person & { restaurant_id: string }) {
    if (!this.commerce.catalog.restaurants.has(p.restaurant_id)) throw new AppError('restaurant_not_found', 'Choose a restaurant from the list.', 404)
    return this.insert(p, 'manager', p.restaurant_id)
  }

  /** Riders register on their own. With a restaurant's code they also become one of its riders, whom its manager can choose. */
  async registerRider(p: Person & Partial<Area> & { code?: string }) {
    if (!p.code) {
      if (!p.city) throw new AppError('area_needed', 'Choose the city you deliver in.')
      return this.insert(p, 'rider', null, area({ ...p, city: p.city }))
    }
    const { rows: [m] } = await this.db.query<Staff>(`SELECT ${COLUMNS} FROM staff WHERE invite=$1 AND role='manager'`, [p.code])
    if (!m) throw new AppError('wrong_code', 'That code does not match a restaurant. Ask your manager for the current one.', 404)
    return this.insert(p, 'rider', m.restaurant_id)
  }

  async logIn(email: string, password: string): Promise<Login> {
    const { rows: [s] } = await this.db.query<Login & { password_hash: string | null }>(`SELECT ${COLUMNS},password_hash FROM staff WHERE email=$1`, [email])
    const ok = await checkPassword(password, s?.password_hash ?? DUMMY)
    if (s && !ok) await this.log(s, 'login_failed')
    if (!s || !ok) throw new AppError('wrong_login', 'That email and password do not match.', 401)
    const { password_hash: _, ...staff } = s
    return staff as Login
  }

  /** A known Google login goes straight in. A new one registers with what was chosen on the form. */
  async google(g: GoogleUser, form: z.output<typeof GoogleStaff>): Promise<Login> {
    const { rows: [s] } = await this.db.query<Login>(`SELECT ${COLUMNS} FROM staff WHERE google_sub=$1`, [g.sub])
    if (s) return s
    const person = { name: form.name || g.name || 'Staff', email: g.email, sub: g.sub }
    if (form.restaurant_id) return this.registerRestaurant({ ...person, restaurant_id: form.restaurant_id })
    if (form.code || form.city) return this.registerRider({ ...person, code: form.code, city: form.city, lat: form.lat, lng: form.lng })
    throw new AppError('not_registered', 'This Google account is not registered yet. Choose Register a restaurant or Register as a rider first.', 404)
  }

  private log(staff: Login, event: string) {
    return this.db.query('INSERT INTO audit_log (at,event,role,staff_id) VALUES ($1,$2,$3,$4)', [this.commerce.now(), event, staff.role, staff.id])
  }

  async issue(staff: Login) {
    await this.log(staff, 'logged_in')
    const token = `tg_staff_${randomBytes(32).toString('base64url')}`
    await this.db.query(`INSERT INTO staff_tokens (hash,staff_id,expires_at) VALUES ($1,$2,now() + interval '${DAYS} days')`, [sha(token), staff.id])
    return token
  }
  async staffFor(token = ''): Promise<Login | undefined> {
    const { rows } = await this.db.query<Login>(`SELECT ${COLUMNS.split(',').map(c => `s.${c}`).join(',')} FROM staff_tokens t JOIN staff s ON s.id=t.staff_id WHERE t.hash=$1 AND t.expires_at>now()`, [sha(token)])
    return rows[0]
  }
  async logOut(token = '') { await this.db.query('DELETE FROM staff_tokens WHERE hash=$1', [sha(token)]) }

  /** A rider who works alone can move to where they are now. */
  async move(me: Staff, to: Area) {
    if (me.restaurant_id) throw new AppError('has_restaurant', 'Your area is around your restaurant.', 409)
    const a = area(to)
    await this.db.query('UPDATE staff SET city=$2,lat=$3,lng=$4 WHERE id=$1', [me.id, a.city, a.lat, a.lng])
  }

  /** Everything one screen needs. A manager sees the restaurant's orders. A rider sees their own deliveries, and what waits at nearby restaurants. */
  async board(me: Staff) {
    const manager = me.role === 'manager', home = homeOf(this.commerce, me), place = me.restaurant_id ? this.commerce.catalog.restaurants.get(me.restaurant_id)! : null
    const { rows } = await this.db.query<OrderRow & { customer: string; rider_id: string | null; rider: string | null; pickup_code: string | null; taken_at: Date | null; picked_up_at: Date | null; real: boolean; address: string; demo_customer: boolean; open_login: boolean }>(
      `SELECT o.*,split_part(u.name,' ',1) AS customer,u.email IS NOT NULL AS real,coalesce(u.email LIKE '%@demo.test',false) AS demo_customer,EXISTS (SELECT 1 FROM staff m WHERE m.restaurant_id=o.restaurant_id AND m.role='manager' AND m.email LIKE '%@demo.test') AS open_login,r.rider_id,r.pickup_code,r.taken_at,r.picked_up_at,r.seen_lat,r.seen_lng,r.seen_at,s.name AS rider FROM orders o JOIN users u ON u.id=o.user_id
       LEFT JOIN deliveries r ON r.order_id=o.id LEFT JOIN staff s ON s.id=r.rider_id
       WHERE o.restaurant_id = ANY($1) ${manager ? '' : 'AND (r.rider_id=$2 OR (r.order_id IS NULL AND u.email IS NOT NULL AND o.cancelled_at IS NULL AND o.out_at>$3))'} ORDER BY ${manager ? '' : '(r.rider_id IS NOT NULL AND r.delivered_at IS NULL AND o.cancelled_at IS NULL) DESC,'} o.placed_at DESC LIMIT 30`, manager ? [[me.restaurant_id]] : [await reach(this.db, this.commerce, me), me.id, this.commerce.now()])
    const ids = rows.map(o => o.id)
    const { rows: items } = await this.db.query<{ order_id: string; name: string; quantity: number }>('SELECT order_id,name,quantity FROM order_items WHERE order_id = ANY($1) ORDER BY dish_id', [ids])
    const { rows: complaints } = manager ? await this.db.query<{ order_id: string; id: string; issue: string }>('SELECT order_id,id,issue FROM complaints WHERE order_id = ANY($1) ORDER BY created_at', [ids]) : { rows: [] }
    const { rows: log } = manager ? await this.db.query<{ order_id: string; at: Date; event: string; role: string; name: string | null }>('SELECT a.order_id,a.at,a.event,a.role,s.name FROM audit_log a LEFT JOIN staff s ON s.id=a.staff_id WHERE a.order_id = ANY($1) ORDER BY a.id', [ids]) : { rows: [] }
    const { rows: riders } = manager ? await this.db.query<{ id: string; name: string }>("SELECT id,name FROM staff WHERE restaurant_id=$1 AND role='rider' ORDER BY name", [me.restaurant_id]) : { rows: [] }
    const { rows: [m] } = manager ? await this.db.query<{ invite: string }>('SELECT invite FROM staff WHERE id=$1', [me.id]) : { rows: [] }
    return {
      me: { name: me.name, role: me.role }, restaurant: place && { name: place.name }, city: home.city, riders, invite: m?.invite ?? null, nearby_km: NEARBY_KM,
      orders: rows.map(o => ({
        order_id: o.id, from: this.from(home, o.restaurant_id),
        // Riders of other restaurants learn the name only once the delivery is theirs
        customer: (o.restaurant_id === me.restaurant_id || o.rider_id) && o.customer || 'Customer', ...this.commerce.progress(o), total: o.total, placed_at: o.placed_at.toISOString(), rider_id: o.rider_id, rider: o.rider, real: o.real,
        taken_at: o.taken_at?.toISOString() ?? null, picked_up_at: o.picked_up_at?.toISOString() ?? null,
        to: o.rider_id === me.id && o.picked_up_at && this.commerce.progress(o).status === 'OUT_FOR_DELIVERY' ? this.door(me, o) : null,
        pickup_code: manager && !o.picked_up_at ? o.pickup_code : null,
        log: log.filter(l => l.order_id === o.id).map(l => ({ at: l.at.toISOString(), event: l.event, by: l.name ?? 'Customer' })),
        items: items.filter(i => i.order_id === o.id).map(i => ({ name: i.name, quantity: i.quantity })),
        complaints: complaints.filter(c => c.order_id === o.id).map(c => ({ complaint_id: c.id, issue: c.issue })),
      })),
    }
  }

  /** Where to bring the food. The demo logins are public, so with those a real customer's address stays hidden: anyone could be reading. */
  private door(me: Staff, o: { address: string; lat: number | null; lng: number | null; restaurant_id: string; demo_customer: boolean; open_login: boolean }) {
    if (!o.demo_customer && (o.open_login || me.email.endsWith('@demo.test'))) return { address: null, map: null }
    const { city } = this.commerce.catalog.restaurants.get(o.restaurant_id)!, centre = CITIES[city]!
    // An address that was only typed sits on the city centre, so the map gets its words instead
    const exact = o.lat !== null && o.lng !== null && distanceKm(centre, { lat: o.lat, lng: o.lng }) > 0.01
    const address = o.address.toLowerCase().includes(city.toLowerCase()) ? o.address : `${o.address}, ${city}`
    return { address, map: `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination: exact ? `${o.lat},${o.lng}` : address })}` }
  }

  /** Where to pick up, when it is not the rider's own restaurant. */
  private from(home: { lat: number; lng: number }, id: string) {
    const r = this.commerce.catalog.restaurants.get(id)!
    return r === home ? null : { name: r.name, km: Number(distanceKm(home, r).toFixed(1)) }
  }

  /** The whole of Twiggy in numbers. Totals only, never a person. There is no way to register as an admin. */
  async metrics() {
    const now = this.commerce.now(), one = async <T>(sql: string, p: unknown[] = []) => (await this.db.query<T>(sql, p)).rows
    const [[total], stages, top, issues, [rating], [people], [riding]] = await Promise.all([
      one<{ orders: number; today: number; sales: number; cancelled: number }>(`SELECT count(*)::int AS orders, count(*) FILTER (WHERE placed_at > $1::timestamptz - interval '24 hours')::int AS today,
        coalesce(sum(total) FILTER (WHERE cancelled_at IS NULL),0)::int AS sales, count(cancelled_at)::int AS cancelled FROM orders`, [now]),
      one<{ status: string; n: number }>(`SELECT CASE WHEN cancelled_at IS NOT NULL THEN 'CANCELLED' WHEN delivered_at <= $1 THEN 'DELIVERED' WHEN out_at <= $1 THEN 'OUT_FOR_DELIVERY'
        WHEN preparing_at <= $1 THEN 'PREPARING' WHEN accepted_at <= $1 THEN 'ACCEPTED' ELSE 'PLACED' END AS status, count(*)::int AS n FROM orders GROUP BY 1`, [now]),
      one<{ name: string; city: string; orders: number; sales: number }>('SELECT r.name,r.city,count(*)::int AS orders,sum(o.total)::int AS sales FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.cancelled_at IS NULL GROUP BY r.id ORDER BY orders DESC,sales DESC,r.id LIMIT 5'),
      one<{ issue: string; n: number }>('SELECT issue,count(*)::int AS n FROM complaints GROUP BY issue ORDER BY n DESC,issue'),
      one<{ average: number | null; n: number }>('SELECT round(avg(rating),1)::float8 AS average,count(*)::int AS n FROM feedback'),
      one<{ customers: number; restaurants: number; riders: number; groups: number }>(`SELECT (SELECT count(*) FROM users WHERE email IS NOT NULL)::int AS customers, (SELECT count(*) FROM staff WHERE role='manager')::int AS restaurants,
        (SELECT count(*) FROM staff WHERE role='rider')::int AS riders, (SELECT count(*) FROM groups)::int AS groups`),
      one<{ by_code: number; wait_seconds: number | null; ride_seconds: number | null; wrong_codes: number }>(`SELECT count(d.delivered_at)::int AS by_code, round(extract(epoch FROM avg(d.taken_at-o.placed_at)))::int AS wait_seconds,
        round(extract(epoch FROM avg(d.delivered_at-d.picked_up_at)))::int AS ride_seconds, (SELECT count(*) FROM audit_log WHERE event LIKE 'wrong%')::int AS wrong_codes FROM deliveries d JOIN orders o ON o.id=d.order_id`),
    ])
    const kept = total!.orders - total!.cancelled
    return { ...total!, average_order: kept ? Math.round(total!.sales / kept) : 0, ...people!, ...riding!, rating: rating!, stages, top, issues }
  }

  /** For reviewers: a manager and a rider at the restaurant used in the README. */
  async seedDemo() {
    const at = 'R085', password = DEMO.password
    // Its login is public, so what visitors did to the menu is undone at every start
    await this.db.query('UPDATE dishes SET removed_at=now() WHERE restaurant_id=$1 AND added AND removed_at IS NULL', [at])
    for (const d of this.commerce.catalog.menus.get(at)!) if (d.added) d.removed = true
    const offer = { restaurant_id: at, percent: 20, min_subtotal: 500, max_discount: 120, dish_ids: null }
    await this.db.query('INSERT INTO offers (restaurant_id,percent,min_subtotal,max_discount) VALUES ($1,$2,$3,$4) ON CONFLICT (restaurant_id) DO UPDATE SET percent=$2,min_subtotal=$3,max_discount=$4,dish_ids=NULL', [at, offer.percent, offer.min_subtotal, offer.max_discount])
    this.commerce.catalog.offers.set(at, offer)
    await this.insert({ name: 'Meera Demo', email: 'restaurant@demo.test', password }, 'manager', at).catch(ignoreTaken)
    await this.insert({ name: 'Kiran Demo', email: 'rider@demo.test', password }, 'rider', at).catch(ignoreTaken)
  }

  /** Totals hold nothing private, so the admin login can be public in the README too. */
  async seedAdmin() {
    await this.db.query("INSERT INTO staff (id,email,password_hash,name,role) VALUES ($1,'admin@demo.test',$2,'Admin Demo','admin') ON CONFLICT DO NOTHING", [randomUUID(), await hashPassword(DEMO.password)])
  }

  private async insert(p: Person, role: Staff['role'], restaurantId: string | null, at?: { city: string; lat: number; lng: number }): Promise<Staff> {
    const { rows } = await this.db.query<Staff>(`INSERT INTO staff (id,email,password_hash,name,role,restaurant_id,invite,google_sub,city,lat,lng) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
      [randomUUID(), p.email, p.password ? await hashPassword(p.password) : null, p.name, role, restaurantId, role === 'manager' ? randomBytes(9).toString('base64url') : null, p.sub ?? null, at?.city ?? null, at?.lat ?? null, at?.lng ?? null])
    if (rows[0]) { await this.log(rows[0], 'registered'); return rows[0] }
    const { rows: [same] } = await this.db.query('SELECT 1 FROM staff WHERE email=$1', [p.email])
    throw same ? new AppError('email_taken', 'This email is already registered. Log in instead.', 409) : new AppError('restaurant_taken', 'This restaurant already has a manager.', 409)
  }
}
/** To about 100 metres: enough to find nearby orders, without keeping somebody's front door. */
function area(a: Area) {
  const { lat, lng } = point(a.city, a.lat, a.lng)
  return { city: a.city, lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) }
}
const ignoreTaken = (e: unknown) => { if (!(e instanceof AppError)) throw e }
