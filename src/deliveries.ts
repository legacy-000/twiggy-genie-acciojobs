import { randomInt } from 'node:crypto'
import { distanceKm, travelMinutes } from './catalog.ts'
import { roadMinutes, SEEN, type Commerce, type OrderRow, type User } from './commerce.ts'
import type { Db, Sql } from './db.ts'
import { AppError } from './errors.ts'
import type { Staff } from './partners.ts'

const WAITING = ['PLACED', 'ACCEPTED', 'PREPARING'], TRIES = 5
/** Once a person has the order the timer must not finish it for them, but nothing may hang forever either. */
const LONGEST = 24 * 3_600_000
/** Further away than this is somebody trying the demo from another city, not a rider on the way. */
const TOO_FAR_KM = 60
/** A rider sees orders from restaurants this close to their area, or to their own restaurant. Idle riders are not tracked. */
export const NEARBY_KM = 5
/** Real minutes to reach the restaurant after taking an order. Then the simulator carries on, so nobody can hold food by not showing up. */
const HOLD = 15 * 60_000
const newCode = () => String(randomInt(10_000)).padStart(4, '0')
interface Delivery { order_id: string; rider_id: string; pickup_code: string; drop_code: string; tries: number; taken_at: Date; picked_up_at: Date | null; delivered_at: Date | null }

/** Where someone's work is centred: their restaurant, or the area a rider who works alone has chosen. */
export function homeOf(commerce: Commerce, me: Staff): { city: string; lat: number; lng: number } {
  return me.restaurant_id ? commerce.catalog.restaurants.get(me.restaurant_id)! : { city: me.city!, lat: me.lat!, lng: me.lng! }
}
/** Restaurants whose orders this person may handle. Others only count with a manager, who has to read out the pickup code. */
export async function reach(sql: Sql, commerce: Commerce, me: Staff): Promise<string[]> {
  if (me.role === 'manager') return [me.restaurant_id!]
  const home = homeOf(commerce, me), near = [...commerce.catalog.restaurants.values()].filter(r => r.city === home.city && distanceKm(r, home) <= NEARBY_KM).map(r => r.id)
  const { rows } = await sql.query<{ restaurant_id: string }>("SELECT restaurant_id FROM staff WHERE role='manager' AND restaurant_id = ANY($1)", [near])
  return [...new Set([...(me.restaurant_id ? [me.restaurant_id] : []), ...rows.map(r => r.restaurant_id)])]
}

/**
 * Real riders. An order is offered to every rider nearby until one takes it. From then on two codes move it
 * along, not the clock: the restaurant's code at pickup and the customer's at the door. Each side only sees its own.
 *
 * Every change locks the rider, then the order, always in that order: two riders cannot take the same order, one
 * rider cannot take two, and nothing deadlocks. The log is written in the same transaction as what it describes.
 */
export class Deliveries {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  take(me: Staff, orderId: string) {
    if (me.role !== 'rider') throw new AppError('riders_only', 'Only a rider can take a delivery.', 403)
    return this.give(me, orderId, me.id)
  }
  /** The manager picks a rider, or swaps one until the food has left. */
  assign(me: Staff, orderId: string, riderId: string) {
    if (me.role !== 'manager') throw new AppError('managers_only', 'Only the manager can give out deliveries.', 403)
    return this.give(me, orderId, riderId)
  }

  private async give(by: Staff, orderId: string, riderId: string) {
    await this.db.tx(async sql => {
      const now = this.commerce.now()
      const { rows: [rider] } = await sql.query("SELECT id FROM staff WHERE id=$1 AND role='rider' AND ($2::text IS NULL OR restaurant_id=$2) FOR UPDATE", [riderId, by.role === 'manager' ? by.restaurant_id : null])
      if (!rider) throw new AppError('rider_not_found', 'That rider does not work for your restaurant.', 404)
      const o = await this.lock(sql, by, orderId), { rows: [d] } = await sql.query<Delivery>('SELECT * FROM deliveries WHERE order_id=$1', [orderId])
      if (d?.rider_id === riderId) return // a double tap
      if (d && by.role === 'rider') throw new AppError('already_taken', 'Another rider was faster. This order is taken.', 409)
      if (!WAITING.includes(this.commerce.progress(o).status)) throw new AppError('too_late', 'This order has already left or is finished.', 409)
      const { rows: [email] } = await sql.query('SELECT 1 FROM users WHERE id=$1 AND email IS NOT NULL', [o.user_id])
      if (!email) throw new AppError('test_order', 'This is an automated test order. The simulator delivers it.', 409)
      // Reviewers share the demo rider. Someone who picked up an order and left must not block it for the next person
      const { rows: left } = await sql.query<{ id: string }>(`UPDATE orders o SET delivered_at=$2,out_at=least(o.out_at,$2) FROM deliveries d JOIN staff s ON s.id=d.rider_id
        WHERE d.order_id=o.id AND d.rider_id=$1 AND s.email='rider@demo.test' AND o.cancelled_at IS NULL AND o.delivered_at>$2 AND greatest(d.taken_at,d.picked_up_at) < $2::timestamptz - interval '10 minutes' RETURNING o.id`, [riderId, now])
      for (const { id } of left) await this.log(sql, id, now, 'left_unfinished', by)
      const { rows: busy } = await sql.query('SELECT 1 FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.rider_id=$1 AND o.cancelled_at IS NULL AND o.delivered_at>$2', [riderId, now])
      if (busy.length) throw new AppError('rider_busy', by.role === 'rider' ? 'Finish your current delivery first.' : 'That rider is already on a delivery.', 409)
      await sql.query(`INSERT INTO deliveries (order_id,rider_id,pickup_code,drop_code,taken_at) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (order_id) DO UPDATE SET rider_id=EXCLUDED.rider_id,pickup_code=EXCLUDED.pickup_code,drop_code=EXCLUDED.drop_code,taken_at=EXCLUDED.taken_at,tries=0`, [orderId, riderId, newCode(), newCode(), now])
      const gone = new Date(now.getTime() + HOLD)
      await sql.query('UPDATE orders SET live_eta=coalesce(live_eta,delivered_at),out_at=$2,delivered_at=$3 WHERE id=$1', [orderId, gone, this.sim(gone, 15)])
      await this.log(sql, orderId, now, by.role === 'rider' ? 'taken' : 'assigned', by)
    })
  }

  /** Back to the pool, and the simulator carries on if nobody else wants it. */
  async release(me: Staff, orderId: string) {
    await this.db.tx(async sql => {
      const now = this.commerce.now(), { d } = await this.mine(sql, me, orderId)
      if (d.picked_up_at) throw new AppError('too_late', 'You already have the food, so you cannot give this order back.', 409)
      await sql.query('DELETE FROM deliveries WHERE order_id=$1', [orderId])
      await sql.query('UPDATE orders SET out_at=$2,delivered_at=$3,live_eta=NULL WHERE id=$1', [orderId, this.sim(now, 15), this.sim(now, 30)])
      await this.log(sql, orderId, now, 'given_back', me)
    })
  }

  pickUp(me: Staff, orderId: string, code: string) { return this.verify(me, orderId, code, 'pickup') }
  deliver(me: Staff, orderId: string, code: string) { return this.verify(me, orderId, code, 'drop') }

  private async verify(me: Staff, orderId: string, code: string, stage: 'pickup' | 'drop') {
    const right = await this.db.tx(async sql => {
      const now = this.commerce.now(), { o, d } = await this.mine(sql, me, orderId)
      if (stage === 'pickup' && d.picked_up_at) throw new AppError('already_picked_up', 'You already picked this order up.', 409)
      if (stage === 'drop' && !d.picked_up_at) throw new AppError('not_picked_up', 'Pick the order up from the restaurant first.', 409)
      const column = stage === 'pickup' ? 'pickup_code' : 'drop_code'
      if (code !== d[column]) {
        // Not thrown here: that would undo the count and the log entry
        const replace = d.tries + 1 >= TRIES
        await sql.query(`UPDATE deliveries SET tries=$2,${column}=$3 WHERE order_id=$1`, [orderId, replace ? 0 : d.tries + 1, replace ? newCode() : d[column]])
        await this.log(sql, orderId, now, stage === 'pickup' ? 'wrong_pickup_code' : 'wrong_delivery_code', me)
        return false
      }
      if (stage === 'pickup') {
        await sql.query('UPDATE deliveries SET picked_up_at=$2,tries=0 WHERE order_id=$1', [orderId, now])
        await sql.query('UPDATE orders SET accepted_at=least(accepted_at,$2),preparing_at=least(preparing_at,$2),out_at=$2,live_eta=$3,delivered_at=$4 WHERE id=$1', [orderId, now, new Date(now.getTime() + (await this.ride(sql, o))), new Date(now.getTime() + LONGEST)])
      } else {
        await sql.query('UPDATE deliveries SET delivered_at=$2,tries=0,seen_lat=NULL,seen_lng=NULL,seen_at=NULL WHERE order_id=$1', [orderId, now])
        await sql.query('UPDATE orders SET delivered_at=$2 WHERE id=$1', [orderId, now])
      }
      await this.log(sql, orderId, now, stage === 'pickup' ? 'picked_up' : 'delivered', me)
      return true
    })
    if (!right) throw new AppError('wrong_code', stage === 'pickup' ? 'That is not the pickup code. Ask the restaurant to read it again.' : 'That is not the delivery code. Ask the customer to read it again.', 409)
  }

  /** The rider's phone says where it is. Accepted only between pickup and the door, kept as one latest spot, and never logged. */
  async seen(me: Staff, orderId: string, at: { lat: number; lng: number }) {
    const { rows: [o] } = await this.db.query<{ lat: number | null; lng: number | null }>(
      'SELECT o.lat,o.lng FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.order_id=$1 AND d.rider_id=$2 AND d.picked_up_at IS NOT NULL AND d.delivered_at IS NULL AND o.cancelled_at IS NULL AND o.delivered_at>$3', [orderId, me.id, this.commerce.now()])
    if (!o) throw new AppError('not_on_the_way', 'You are not carrying this order.', 409)
    if (o.lat === null || o.lng === null || distanceKm(at, { lat: o.lat, lng: o.lng }) > TOO_FAR_KM) throw new AppError('too_far', 'You are too far from this delivery, so the customer sees an estimate instead of your location.', 409)
    // Checked again here: the food may have been handed over a moment ago
    await this.db.query('UPDATE deliveries SET seen_lat=$3,seen_lng=$4,seen_at=$5 WHERE order_id=$1 AND rider_id=$2 AND delivered_at IS NULL', [orderId, me.id, Number(at.lat.toFixed(5)), Number(at.lng.toFixed(5)), this.commerce.now()])
  }

  /** What the customer sees. Only the web app shows the code, never an assistant. */
  async forCustomer(user: User, orderId: string) {
    const { rows: [d] } = await this.db.query<Delivery & { rider: string }>("SELECT d.*,split_part(s.name,' ',1) AS rider FROM deliveries d JOIN orders o ON o.id=d.order_id JOIN staff s ON s.id=d.rider_id WHERE d.order_id=$1 AND o.user_id=$2 AND o.cancelled_at IS NULL AND (d.picked_up_at IS NOT NULL OR o.out_at>$3)", [orderId, user.id, this.commerce.now()])
    return d ? { rider: d.rider, code: d.delivered_at ? null : d.drop_code, picked_up_at: d.picked_up_at?.toISOString() ?? null } : null
  }

  /**
   * When the food should arrive. With a real rider this moves: it cannot be sooner than the ride still ahead,
   * so an order that waits on the counter shows as late instead of promising a time that has passed.
   */
  async arrival(user: User, orderId: string) {
    const { rows: [o] } = await this.db.query<OrderRow & { picked_up_at: Date | null }>(`SELECT o.*,d.picked_up_at,${SEEN} FROM orders o LEFT JOIN deliveries d ON d.order_id=o.id WHERE o.id=$1 AND o.user_id=$2`, [orderId, user.id])
    if (!o || ['DELIVERED', 'CANCELLED'].includes(this.commerce.progress(o).status)) return null
    const road = roadMinutes(o)
    if (road) { // a real phone moves in real minutes, so the promise is counted in real minutes too
      const at = this.commerce.now().getTime() + road * 60_000
      return { at: new Date(Math.ceil(at / 60_000) * 60_000).toISOString(), late: at - (o.placed_at.getTime() + o.eta_minutes * 60_000) > 60_000 }
    }
    const now = this.commerce.now().getTime(), promised = this.sim(o.placed_at, o.eta_minutes).getTime()
    const soonest = !o.live_eta ? 0 : now + (o.picked_up_at ? 30_000 : await this.ride(this.db, o))
    const at = Math.max((o.live_eta ?? o.delivered_at).getTime(), soonest)
    return { at: new Date(Math.ceil(at / 60_000) * 60_000).toISOString(), late: at - promised > 60_000 }
  }

  /** How long a ride takes: the middle of this restaurant's last 20 real ones, or the distance until there are three. */
  private async ride(sql: Sql, o: OrderRow) {
    const { rows } = await sql.query<{ ms: number }>(`SELECT extract(epoch FROM d.delivered_at-d.picked_up_at)::float8*1000 AS ms FROM deliveries d JOIN orders o ON o.id=d.order_id
      WHERE o.restaurant_id=$1 AND d.delivered_at IS NOT NULL ORDER BY d.delivered_at DESC LIMIT 20`, [o.restaurant_id])
    if (rows.length >= 3) return rows.map(r => r.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)]!
    const minutes = o.lat === null || o.lng === null ? o.eta_minutes / 2 : travelMinutes(this.commerce.catalog.restaurants.get(o.restaurant_id)!, { lat: o.lat, lng: o.lng })
    return (Math.max(1, minutes) * 60_000) / this.commerce.simSpeed
  }

  private async mine(sql: Sql, me: Staff, orderId: string) {
    const o = await this.lock(sql, me, orderId), { rows: [d] } = await sql.query<Delivery>('SELECT * FROM deliveries WHERE order_id=$1 AND rider_id=$2', [orderId, me.id])
    if (!d) throw new AppError('not_your_delivery', 'This is not your delivery.', 403)
    if (['DELIVERED', 'CANCELLED'].includes(this.commerce.progress(o).status)) throw new AppError('order_finished', 'That order is already finished or was cancelled.', 409)
    return { o, d }
  }
  private async lock(sql: Sql, me: Staff, orderId: string) {
    const { rows: [o] } = await sql.query<OrderRow & { user_id: string }>('SELECT * FROM orders WHERE id=$1 AND restaurant_id = ANY($2) FOR UPDATE', [orderId, await reach(sql, this.commerce, me)])
    if (!o) throw new AppError('order_not_found', me.role === 'manager' ? 'Your restaurant has no such order.' : 'There is no such order near you.', 404)
    return o
  }
  private sim(from: Date, minutes: number) { return new Date(from.getTime() + (minutes * 60_000) / this.commerce.simSpeed) }
  private log(sql: Sql, orderId: string, at: Date, event: string, by: Staff) {
    return sql.query('INSERT INTO audit_log (at,event,order_id,role,staff_id) VALUES ($1,$2,$3,$4,$5)', [at, event, orderId, by.role, by.id])
  }
}
