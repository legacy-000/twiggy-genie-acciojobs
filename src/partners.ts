import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkPassword, DEMO, DUMMY, hashPassword, sha } from './auth.ts'
import type { Commerce, OrderRow } from './commerce.ts'
import type { Db } from './db.ts'
import { AppError } from './errors.ts'

const who = { name: z.string().trim().min(1).max(60), email: z.email().max(200).transform(e => e.toLowerCase()), password: z.string().min(8).max(200) }
export const RegisterRestaurant = z.object({ ...who, restaurant_id: z.string().max(10) })
export const RegisterRider = z.object({ ...who, code: z.string().trim().max(40) })
export interface Staff { id: string; name: string; email: string; role: 'manager' | 'rider'; restaurant_id: string }
export type Login = Staff | (Omit<Staff, 'role' | 'restaurant_id'> & { role: 'admin'; restaurant_id: null })
const COLUMNS = 'id,name,email,role,restaurant_id', DAYS = 14

/**
 * The restaurant's side: a manager sees the orders customers place there and gives them to riders.
 * Anyone can register here and nobody checks that they own the restaurant, so no screen ever shows
 * a customer's surname, email, address or allergies. The simulator still moves orders along.
 */
export class Partners {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  /** Restaurants that nobody manages yet. */
  async free(query: string) {
    const { rows } = await this.db.query<{ restaurant_id: string }>("SELECT restaurant_id FROM staff WHERE role='manager'")
    const taken = new Set(rows.map(r => r.restaurant_id)), q = query.trim().toLowerCase()
    return { restaurants: [...this.commerce.catalog.restaurants.values()].filter(r => !taken.has(r.id) && `${r.name} ${r.city}`.toLowerCase().includes(q)).slice(0, 20).map(r => ({ restaurant_id: r.id, name: r.name, city: r.city })) }
  }

  async registerRestaurant(p: z.output<typeof RegisterRestaurant>) {
    if (!this.commerce.catalog.restaurants.has(p.restaurant_id)) throw new AppError('restaurant_not_found', 'Choose a restaurant from the list.', 404)
    return this.insert(p, 'manager', p.restaurant_id)
  }

  /** A rider belongs to the restaurant whose code they were given. */
  async registerRider(p: z.output<typeof RegisterRider>) {
    const { rows: [m] } = await this.db.query<Staff>(`SELECT ${COLUMNS} FROM staff WHERE invite=$1 AND role='manager'`, [p.code])
    if (!m) throw new AppError('wrong_code', 'That code does not match a restaurant. Ask your manager for the current one.', 404)
    return this.insert(p, 'rider', m.restaurant_id)
  }

  async logIn(email: string, password: string): Promise<Login> {
    const { rows: [s] } = await this.db.query<Login & { password_hash: string }>(`SELECT ${COLUMNS},password_hash FROM staff WHERE email=$1`, [email])
    const ok = await checkPassword(password, s?.password_hash ?? DUMMY)
    if (!s || !ok) throw new AppError('wrong_login', 'That email and password do not match.', 401)
    const { password_hash: _, ...staff } = s
    return staff as Login
  }

  async issue(staff: Login) {
    const token = `tg_staff_${randomBytes(32).toString('base64url')}`
    await this.db.query(`INSERT INTO staff_tokens (hash,staff_id,expires_at) VALUES ($1,$2,now() + interval '${DAYS} days')`, [sha(token), staff.id])
    return token
  }
  async staffFor(token = ''): Promise<Login | undefined> {
    const { rows } = await this.db.query<Login>(`SELECT ${COLUMNS.split(',').map(c => `s.${c}`).join(',')} FROM staff_tokens t JOIN staff s ON s.id=t.staff_id WHERE t.hash=$1 AND t.expires_at>now()`, [sha(token)])
    return rows[0]
  }
  async logOut(token = '') { await this.db.query('DELETE FROM staff_tokens WHERE hash=$1', [sha(token)]) }

  /** Everything one screen needs. A manager sees the restaurant's orders, a rider only their own deliveries. */
  async board(me: Staff) {
    const manager = me.role === 'manager', place = this.commerce.catalog.restaurants.get(me.restaurant_id)!
    const { rows } = await this.db.query<OrderRow & { customer: string; rider_id: string | null; rider: string | null }>(
      `SELECT o.*,split_part(u.name,' ',1) AS customer,r.rider_id,s.name AS rider FROM orders o JOIN users u ON u.id=o.user_id
       LEFT JOIN order_riders r ON r.order_id=o.id LEFT JOIN staff s ON s.id=r.rider_id
       WHERE o.restaurant_id=$1 ${manager ? '' : 'AND r.rider_id=$2'} ORDER BY o.placed_at DESC LIMIT 30`, manager ? [me.restaurant_id] : [me.restaurant_id, me.id])
    const ids = rows.map(o => o.id)
    const { rows: items } = await this.db.query<{ order_id: string; name: string; quantity: number }>('SELECT order_id,name,quantity FROM order_items WHERE order_id = ANY($1) ORDER BY dish_id', [ids])
    const { rows: complaints } = manager ? await this.db.query<{ order_id: string; id: string; issue: string }>('SELECT order_id,id,issue FROM complaints WHERE order_id = ANY($1) ORDER BY created_at', [ids]) : { rows: [] }
    const { rows: riders } = manager ? await this.db.query<{ id: string; name: string }>("SELECT id,name FROM staff WHERE restaurant_id=$1 AND role='rider' ORDER BY name", [me.restaurant_id]) : { rows: [] }
    const { rows: [m] } = manager ? await this.db.query<{ invite: string }>('SELECT invite FROM staff WHERE id=$1', [me.id]) : { rows: [] }
    return {
      me: { name: me.name, role: me.role }, restaurant: { name: place.name, city: place.city }, riders, invite: m?.invite ?? null,
      orders: rows.map(o => ({
        order_id: o.id, customer: o.customer || 'Customer', ...this.commerce.progress(o), total: o.total, placed_at: o.placed_at.toISOString(), rider_id: o.rider_id, rider: o.rider,
        items: items.filter(i => i.order_id === o.id).map(i => ({ name: i.name, quantity: i.quantity })),
        complaints: complaints.filter(c => c.order_id === o.id).map(c => ({ complaint_id: c.id, issue: c.issue })),
      })),
    }
  }

  /** The whole of Twiggy in numbers. Totals only, never a person. There is no way to register as an admin. */
  async metrics() {
    const now = this.commerce.now(), one = async <T>(sql: string, p: unknown[] = []) => (await this.db.query<T>(sql, p)).rows
    const [[total], stages, top, issues, [rating], [people]] = await Promise.all([
      one<{ orders: number; today: number; sales: number; cancelled: number }>(`SELECT count(*)::int AS orders, count(*) FILTER (WHERE placed_at > $1::timestamptz - interval '24 hours')::int AS today,
        coalesce(sum(total) FILTER (WHERE cancelled_at IS NULL),0)::int AS sales, count(cancelled_at)::int AS cancelled FROM orders`, [now]),
      one<{ status: string; n: number }>(`SELECT CASE WHEN cancelled_at IS NOT NULL THEN 'CANCELLED' WHEN delivered_at <= $1 THEN 'DELIVERED' WHEN out_at <= $1 THEN 'OUT_FOR_DELIVERY'
        WHEN preparing_at <= $1 THEN 'PREPARING' WHEN accepted_at <= $1 THEN 'ACCEPTED' ELSE 'PLACED' END AS status, count(*)::int AS n FROM orders GROUP BY 1`, [now]),
      one<{ name: string; city: string; orders: number; sales: number }>('SELECT r.name,r.city,count(*)::int AS orders,sum(o.total)::int AS sales FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.cancelled_at IS NULL GROUP BY r.id ORDER BY orders DESC,sales DESC,r.id LIMIT 5'),
      one<{ issue: string; n: number }>('SELECT issue,count(*)::int AS n FROM complaints GROUP BY issue ORDER BY n DESC,issue'),
      one<{ average: number | null; n: number }>('SELECT round(avg(rating),1)::float8 AS average,count(*)::int AS n FROM feedback'),
      one<{ customers: number; restaurants: number; riders: number; groups: number }>(`SELECT (SELECT count(*) FROM users WHERE email IS NOT NULL)::int AS customers, (SELECT count(*) FROM staff WHERE role='manager')::int AS restaurants,
        (SELECT count(*) FROM staff WHERE role='rider')::int AS riders, (SELECT count(*) FROM groups)::int AS groups`),
    ])
    const kept = total!.orders - total!.cancelled
    return { ...total!, average_order: kept ? Math.round(total!.sales / kept) : 0, ...people!, rating: rating!, stages, top, issues }
  }

  async assign(me: Staff, orderId: string, riderId: string) {
    if (me.role !== 'manager') throw new AppError('managers_only', 'Only the manager can give out deliveries.', 403)
    const { rows: [o] } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE id=$1 AND restaurant_id=$2', [orderId, me.restaurant_id])
    if (!o) throw new AppError('order_not_found', 'Your restaurant has no such order.', 404)
    if (['DELIVERED', 'CANCELLED'].includes(this.commerce.progress(o).status)) throw new AppError('order_finished', 'That order is already finished.', 409)
    const { rows } = await this.db.query(`INSERT INTO order_riders (order_id,rider_id) SELECT $1,id FROM staff WHERE id=$2 AND role='rider' AND restaurant_id=$3
      ON CONFLICT (order_id) DO UPDATE SET rider_id=EXCLUDED.rider_id RETURNING order_id`, [orderId, riderId, me.restaurant_id])
    if (!rows.length) throw new AppError('rider_not_found', 'That rider does not work for your restaurant.', 404)
  }

  /** For reviewers: a manager and a rider at the restaurant used in the README. */
  async seedDemo() {
    const at = 'R085', password = DEMO.password
    await this.insert({ name: 'Meera Demo', email: 'restaurant@demo.test', password }, 'manager', at).catch(ignoreTaken)
    await this.insert({ name: 'Kiran Demo', email: 'rider@demo.test', password }, 'rider', at).catch(ignoreTaken)
  }

  /** Totals hold nothing private, so the admin login can be public in the README too. */
  async seedAdmin() {
    await this.db.query("INSERT INTO staff (id,email,password_hash,name,role) VALUES ($1,'admin@demo.test',$2,'Admin Demo','admin') ON CONFLICT DO NOTHING", [randomUUID(), await hashPassword(DEMO.password)])
  }

  private async insert(p: { name: string; email: string; password: string }, role: Staff['role'], restaurantId: string): Promise<Staff> {
    const { rows } = await this.db.query<Staff>(`INSERT INTO staff (id,email,password_hash,name,role,restaurant_id,invite) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
      [randomUUID(), p.email, await hashPassword(p.password), p.name, role, restaurantId, role === 'manager' ? randomBytes(9).toString('base64url') : null])
    if (rows[0]) return rows[0]
    const { rows: [same] } = await this.db.query('SELECT 1 FROM staff WHERE email=$1', [p.email])
    throw same ? new AppError('email_taken', 'This email is already registered. Log in instead.', 409) : new AppError('restaurant_taken', 'This restaurant already has a manager.', 409)
  }
}
const ignoreTaken = (e: unknown) => { if (!(e instanceof AppError)) throw e }
