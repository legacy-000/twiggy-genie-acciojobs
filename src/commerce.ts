import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { Db, Sql } from './db.ts'
import { AppError } from './errors.ts'
import { distanceKm, offerDiscount, travelMinutes, type Catalog, type Dish, type Restaurant, type SearchFilters } from './catalog.ts'
import { problems, type Allergen, type Diet } from './safety.ts'

export interface User {
  id: string; email: string | null; name: string; diet: Diet; allergens: Allergen[]
  city: string; address: string; lat: number; lng: number; budget: number | null; offers_enabled: boolean
}
export const USER_COLUMNS = 'id,email,name,diet,allergens,city,address,lat,lng,budget,offers_enabled'

export const LARGE_ORDER = 2000
export const MAX_QUANTITY = 50
const CONFIRMATION_MINUTES = 10
export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const
export type Status = (typeof STATUSES)[number]
export const ISSUES = ['late', 'missing_item', 'wrong_item', 'cold', 'allergy_concern', 'other'] as const

interface Line { dish: Dish; quantity: number }
export interface OrderRow {
  id: string; restaurant_id: string; subtotal: number; discount: number; total: number; address: string; eta_minutes: number
  lat: number | null; lng: number | null
  placed_at: Date; accepted_at: Date; preparing_at: Date; out_at: Date; delivered_at: Date; cancelled_at: Date | null
  /** Set while a real rider has the order: the expected arrival, since delivered_at is then decided at the door. */
  live_eta: Date | null
  /** The rider's real position, when their phone shares it. From `deliveries`. */
  seen_lat?: number | null; seen_lng?: number | null; seen_at?: Date | null
}
export const SEEN = 'd.seen_lat,d.seen_lng,d.seen_at'
/** Minutes left on the road, going by the rider's phone. Real minutes: a real rider cannot be sped up like the simulator. */
export const roadMinutes = (o: OrderRow) => (o.seen_at && o.lat !== null && o.lng !== null ? Math.max(1, travelMinutes({ lat: o.seen_lat!, lng: o.seen_lng! }, { lat: o.lat, lng: o.lng })) : null)

export class Commerce {
  constructor(
    private readonly db: Db,
    readonly catalog: Catalog,
    /** How much faster than real life orders move. */
    readonly simSpeed = 10,
    readonly now: () => Date = () => new Date(),
  ) {}

  search(user: User, filters: SearchFilters) {
    const s = this.catalog.search(filters, user, user, user.offers_enabled)
    return {
      total_found: s.total,
      restaurants: s.results.map(x => ({
        ...this.summary(x.restaurant, user),
        eta_minutes: x.eta,
        matching_dishes: x.matches.slice(0, 3).map(d => this.dishView(d, x.travel)),
        more_matching_dishes: Math.max(0, x.matches.length - 3),
      })),
      hidden_for_safety: { dishes: s.hiddenDishes, reasons: s.hiddenReasons },
      similar_names: s.similar.map(r => ({ restaurant_id: r.id, name: r.name, is_open: r.is_open })),
      ignored_words: s.ignored,
      profile_applied: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget },
    }
  }

  menu(user: User, restaurantId: string) {
    const r = this.restaurant(restaurantId), travel = r.city === user.city ? travelMinutes(r, user) : null
    const dishes = [], unavailable = []
    for (const d of this.catalog.menu(r.id, user.offers_enabled)) {
      const why = problems(d, user)
      if (why.length) unavailable.push({ dish_id: d.id, name: d.name, reason: why.join(', ') })
      else dishes.push(this.dishView(d, travel))
    }
    return { restaurant: this.summary(r, user), dishes, not_suitable_for_you: unavailable }
  }

  /** mode "add" puts more in the cart; "set" makes the quantity exact, and 0 removes the dish. */
  async addToCart(user: User, input: { dish_id: string; quantity: number; mode?: 'add' | 'set'; replace_cart?: boolean }, alongside?: (sql: Sql) => Promise<void>) {
    const mode = input.mode ?? 'add'
    if (!Number.isInteger(input.quantity) || input.quantity < 0) throw new AppError('invalid_quantity', 'Quantity must be a whole number, 0 or more.')
    if (mode === 'add' && input.quantity === 0) throw new AppError('invalid_quantity', 'Quantity must be at least 1. To remove a dish, use mode "set" with quantity 0.')
    return this.db.tx(async sql => {
      const u = await this.lock(sql, user.id)
      await alongside?.(sql)
      const dish = this.catalog.dishes.get(input.dish_id)
      if (!dish) throw new AppError('dish_not_found', `There is no dish ${input.dish_id}. Use search_restaurants or get_menu to find dish ids.`, 404)
      const removing = mode === 'set' && input.quantity === 0
      if (!removing) this.assertOrderable(dish, this.restaurant(dish.restaurant_id), u)
      let lines = await this.lines(sql, u.id)
      const other = lines.find(l => l.dish.restaurant_id !== dish.restaurant_id)
      if (other && !removing) {
        if (!input.replace_cart) {
          throw new AppError('different_restaurant', `The cart already has dishes from ${this.restaurant(other.dish.restaurant_id).name}, and one order covers one restaurant. Ask the user, then retry with replace_cart: true to empty the cart first.`, 409)
        }
        await sql.query('DELETE FROM cart_items WHERE user_id=$1', [u.id])
        lines = []
      }
      const quantity = input.quantity + (mode === 'add' ? lines.find(l => l.dish.id === dish.id)?.quantity ?? 0 : 0)
      if (quantity > MAX_QUANTITY) throw new AppError('invalid_quantity', `At most ${MAX_QUANTITY} of one dish per order.`)
      if (quantity === 0) await sql.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [u.id, dish.id])
      else await sql.query('INSERT INTO cart_items (user_id,dish_id,quantity,added_at) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id,dish_id) DO UPDATE SET quantity=$3', [u.id, dish.id, quantity, this.now()])
      await this.voidConfirmations(sql, u.id)
      return this.cartView(u, await this.lines(sql, u.id))
    })
  }

  /** Takes some of a dish out again, for a friend who changed their mind. The host may have removed it already. */
  async takeBack(userId: string, find: (sql: Sql) => Promise<{ dish_id: string; quantity: number }>) {
    await this.db.tx(async sql => {
      const u = await this.lock(sql, userId), { dish_id, quantity } = await find(sql)
      const { rows } = await sql.query('UPDATE cart_items SET quantity=quantity-$3 WHERE user_id=$1 AND dish_id=$2 AND quantity>$3 RETURNING dish_id', [u.id, dish_id, quantity])
      if (!rows.length) await sql.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [u.id, dish_id])
      await this.voidConfirmations(sql, u.id)
    })
  }

  async user(id: string): Promise<User> {
    const { rows: [u] } = await this.db.query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id=$1`, [id])
    if (!u) throw new AppError('unauthorized', 'This account no longer exists.', 401)
    return u
  }

  async cart(user: User) {
    return this.cartView(user, await this.lines(this.db, user.id))
  }

  /** Prices the cart and issues a confirmation id for exactly what the user is shown. */
  async preview(user: User) {
    return this.db.tx(async sql => {
      const u = await this.lock(sql, user.id)
      const lines = await this.lines(sql, u.id)
      await this.assertCart(sql, lines, u)
      const cart = this.cartView(u, lines), reasons = secondLookReasons(cart)
      return { ...cart, ...(await this.issue(sql, u, lines, 1)), needs_second_confirmation: reasons.length > 0, second_confirmation_reasons: reasons }
    })
  }

  /**
   * The only way to create an order. In one transaction it checks the confirmation, re-checks safety, stock and price,
   * and either places the order or, for large and over-budget orders, issues a second confirmation instead.
   */
  async place(user: User, confirmationId: string) {
    return this.db.tx(async sql => {
      const u = await this.lock(sql, user.id)
      const { rows: [c] } = await sql.query<{ fingerprint: string; step: number; expires_at: Date; used_at: Date | null }>(
        'SELECT fingerprint,step,expires_at,used_at FROM confirmations WHERE id=$1 AND user_id=$2', [confirmationId, u.id])
      if (!c) throw new AppError('invalid_confirmation', 'That confirmation_id is not valid. Call preview_order, show the user the preview, and use the id it returns.')
      if (c.used_at) {
        const { rows: [o] } = await sql.query<{ id: string }>('SELECT id FROM orders WHERE confirmation_id=$1', [confirmationId])
        throw new AppError('confirmation_used', o ? `That confirmation was already used for order ${o.id}. Nothing new was ordered.`
          : 'That confirmation was already used. Use the newer confirmation_id, or call preview_order again.', 409)
      }
      const now = this.now()
      if (c.expires_at <= now) throw new AppError('confirmation_expired', 'That confirmation has expired, or the cart changed after it was issued. Call preview_order again and show the user the new preview.')
      const lines = await this.lines(sql, u.id)
      await this.assertCart(sql, lines, u)
      if (c.fingerprint !== this.fingerprint(u, lines)) throw new AppError('cart_changed', 'The cart, price or address changed since the preview. Call preview_order again.', 409)

      const cart = this.cartView(u, lines), reasons = secondLookReasons(cart)
      await sql.query('UPDATE confirmations SET used_at=$2 WHERE id=$1', [confirmationId, now])
      if (reasons.length && c.step === 1) {
        return {
          status: 'needs_second_confirmation' as const, ...(await this.issue(sql, u, lines, 2)), reasons, total: cart.total,
          message: `Not ordered yet: ${reasons.join(' and ')}. Ask the user again, and only if they say yes, call place_order with this new confirmation_id.`,
        }
      }

      const r = this.restaurant(lines[0]!.dish.restaurant_id)
      const id = `TG${Array.from({ length: 8 }, () => '23456789ABCDEFGHJKMNPQRSTVWXYZ'[randomInt(30)]).join('')}`
      const prep = Math.max(...lines.map(l => l.dish.prep_minutes))
      const at = (minutes: number) => new Date(now.getTime() + (minutes * 60_000) / this.simSpeed)
      await sql.query(
        `INSERT INTO orders (id,user_id,confirmation_id,restaurant_id,subtotal,discount,total,address,eta_minutes,placed_at,accepted_at,preparing_at,out_at,delivered_at,lat,lng)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, u.id, confirmationId, r.id, cart.subtotal, cart.discount, cart.total, u.address, cart.eta_minutes, now, at(1), at(2), at(prep), at(cart.eta_minutes!), u.lat, u.lng])
      for (const l of lines) await sql.query('INSERT INTO order_items (order_id,dish_id,name,unit_price,quantity) VALUES ($1,$2,$3,$4,$5)', [id, l.dish.id, l.dish.name, l.dish.price, l.quantity])
      await sql.query('DELETE FROM cart_items WHERE user_id=$1', [u.id])
      await sql.query('UPDATE groups SET closed_at=$2 WHERE host_id=$1 AND closed_at IS NULL', [u.id, now])
      await this.voidConfirmations(sql, u.id)
      return { status: 'placed' as const, order: await this.orderView(sql, u.id, id), message: `Order ${id} is placed.` }
    })
  }

  /** Where a stored order is right now. */
  progress(o: OrderRow) {
    const status = statusAt(o, this.now()), done = status === 'DELIVERED' || status === 'CANCELLED'
    const road = status === 'OUT_FOR_DELIVERY' ? roadMinutes(o) : null
    return { status, minutes_left: done ? 0 : road ?? Math.max(1, Math.ceil((((o.live_eta ?? o.delivered_at).getTime() - this.now().getTime()) * this.simSpeed) / 60_000)) }
  }

  /** Without an id, the most recent order. */
  async track(user: User, orderId?: string) {
    return this.orderView(this.db, user.id, orderId)
  }

  async orders(user: User, limit = 20) {
    const { rows } = await this.db.query<{ id: string }>('SELECT id FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT $2', [user.id, limit])
    return Promise.all(rows.map(r => this.orderView(this.db, user.id, r.id)))
  }

  async cancel(user: User, orderId: string) {
    return this.db.tx(async sql => {
      const u = await this.lock(sql, user.id)
      const o = await this.orderView(sql, u.id, orderId)
      if (o.status === 'CANCELLED') throw new AppError('already_cancelled', `Order ${orderId} is already cancelled.`, 409)
      if (!o.can_cancel) throw new AppError('too_late_to_cancel', `Order ${orderId} is ${o.status === 'DELIVERED' ? 'already delivered' : 'out for delivery'}, so it can no longer be cancelled.`, 409)
      // Checked again in the update itself: a rider may have picked the food up a moment ago
      const { rows } = await sql.query('UPDATE orders SET cancelled_at=$2 WHERE id=$1 AND out_at>$2 RETURNING id', [orderId, this.now()])
      if (!rows.length) throw new AppError('too_late_to_cancel', `Order ${orderId} is out for delivery, so it can no longer be cancelled.`, 409)
      return this.orderView(sql, u.id, orderId)
    })
  }

  async feedback(user: User, input: { order_id: string; rating: number; issues?: string[]; comment?: string; dishes?: { dish_id: string; stars: number }[]; share?: boolean }) {
    const o = await this.orderView(this.db, user.id, input.order_id)
    if (o.status !== 'DELIVERED') throw new AppError('not_delivered', 'Feedback opens once the order is delivered.', 409)
    const rated = new Map((input.dishes ?? []).map(d => [d.dish_id, d.stars]))
    for (const id of rated.keys()) if (!o.items.some(i => i.dish_id === id)) throw new AppError('dish_not_found', 'You can only rate dishes from this order.', 404)
    await this.db.tx(async sql => {
      const { rows } = await sql.query('INSERT INTO feedback (order_id,rating,issues,comment,shared) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING order_id',
        [input.order_id, input.rating, input.issues ?? [], input.comment ?? '', input.share ?? false])
      if (!rows.length) throw new AppError('feedback_exists', 'Feedback was already given for this order.', 409)
      for (const [id, stars] of rated) await sql.query('INSERT INTO dish_ratings (order_id,dish_id,stars) VALUES ($1,$2,$3)', [input.order_id, id, stars])
    })
    const allergy = input.issues?.includes('allergy_concern')
    return { order_id: input.order_id, message: allergy ? 'Feedback saved. If anyone feels unwell after eating, call 112 now.' : 'Feedback saved. Thank you.' }
  }

  /** Records a problem with an order, the latest one if no id is given. Nobody handles these in a demo, so no answer may promise a refund. */
  async complain(user: User, input: { order_id?: string; issue: (typeof ISSUES)[number]; details?: string }) {
    const o = await this.orderView(this.db, user.id, input.order_id)
    let made = false
    for (let i = 0; i < 5 && !made; i++) { // the number is short enough to say aloud, so it can be taken already
      const { rows } = await this.db.query('INSERT INTO complaints (id,order_id,issue,details,created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',
        [`TC${randomInt(100_000, 1_000_000)}`, o.order_id, input.issue, input.details ?? '', this.now()])
      made = !!rows.length
      if (!made && (await this.complaints(user)).complaints.some(c => c.order_id === o.order_id && c.issue === input.issue)) break
    }
    const complaint = (await this.complaints(user)).complaints.find(c => c.order_id === o.order_id && c.issue === input.issue)
    if (!complaint) throw new Error('no free complaint number')
    return {
      complaint, already_recorded: !made,
      message: `${input.issue === 'allergy_concern' ? 'If anyone feels unwell, call 112 now. ' : ''}${made ? 'Recorded' : 'This was already recorded'} as complaint ${complaint.complaint_id}. This is a demo without a support team, so no refund or replacement can be promised.`,
    }
  }

  async complaints(user: User) {
    const { rows } = await this.db.query<{ id: string; order_id: string; restaurant_id: string; issue: (typeof ISSUES)[number]; details: string; created_at: Date }>(
      'SELECT c.*,o.restaurant_id FROM complaints c JOIN orders o ON o.id=c.order_id WHERE o.user_id=$1 ORDER BY c.created_at DESC,c.id LIMIT 20', [user.id])
    return { complaints: rows.map(c => ({ complaint_id: c.id, order_id: c.order_id, restaurant: this.restaurant(c.restaurant_id).name, issue: c.issue, details: c.details, status: 'RECORDED' as const, created_at: c.created_at.toISOString() })) }
  }

  // ---- internals ----

  private restaurant(id: string): Restaurant {
    const r = this.catalog.restaurants.get(id)
    if (!r) throw new AppError('restaurant_not_found', `There is no restaurant ${id}. Use search_restaurants to find restaurant ids.`, 404)
    return r
  }

  private assertOrderable(dish: Dish, r: Restaurant, u: User) {
    if (dish.removed || (dish.added && !u.offers_enabled)) throw new AppError('dish_not_found', `${dish.name} is not on the menu any more. Remove it from the cart and offer another dish.`, 404)
    const why = problems(dish, u)
    if (why.length) throw new AppError('not_safe_for_user', `${dish.name} is not suitable for this user: ${why.join(', ')}. Offer a different dish; this cannot be overridden.`)
    if (r.city !== u.city) throw new AppError('out_of_area', `${r.name} is in ${r.city} and cannot deliver to ${u.city}.`)
    if (!r.is_open) throw new AppError('restaurant_closed', `${r.name} is closed and cannot take orders. Suggest an open restaurant.`)
  }

  /** Re-reads the database rather than trusting memory: this runs right before money would change hands. */
  private async assertCart(sql: Sql, lines: Line[], u: User) {
    if (!lines.length) throw new AppError('cart_empty', 'The cart is empty. Add a dish first.')
    const { rows } = await sql.query<Dish & { is_open: boolean }>(
      `SELECT d.id,d.veg_type,d.jain_friendly,d.allergens,d.price,d.removed_at IS NOT NULL AS removed,r.is_open FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id = ANY($1)`, [lines.map(l => l.dish.id)])
    for (const l of lines) {
      const fresh = rows.find(r => r.id === l.dish.id)!
      this.assertOrderable({ ...l.dish, ...fresh }, { ...this.restaurant(l.dish.restaurant_id), is_open: fresh.is_open }, u)
      if (fresh.price !== l.dish.price) throw new AppError('price_changed', `The price of ${l.dish.name} changed. Try again shortly.`, 409)
    }
  }

  /** Locks the user's row, so two requests from one user cannot interleave. */
  private async lock(sql: Sql, userId: string): Promise<User> {
    const { rows: [u] } = await sql.query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id=$1 FOR UPDATE`, [userId])
    if (!u) throw new AppError('unauthorized', 'This account no longer exists.', 401)
    return u
  }

  private async lines(sql: Sql, userId: string): Promise<Line[]> {
    const { rows } = await sql.query<{ dish_id: string; quantity: number }>('SELECT dish_id,quantity FROM cart_items WHERE user_id=$1 ORDER BY added_at,dish_id', [userId])
    return rows.map(r => ({ dish: this.catalog.dishes.get(r.dish_id)!, quantity: r.quantity }))
  }

  private async issue(sql: Sql, u: User, lines: Line[], step: 1 | 2) {
    const id = `conf_${randomBytes(18).toString('base64url')}`
    const expires = new Date(this.now().getTime() + CONFIRMATION_MINUTES * 60_000)
    await sql.query('INSERT INTO confirmations (id,user_id,fingerprint,step,expires_at) VALUES ($1,$2,$3,$4,$5)', [id, u.id, this.fingerprint(u, lines), step, expires])
    return { confirmation_id: id, expires_at: expires.toISOString() }
  }

  private async voidConfirmations(sql: Sql, userId: string) {
    await sql.query('UPDATE confirmations SET expires_at=$2 WHERE user_id=$1 AND used_at IS NULL AND expires_at>$2', [userId, this.now()])
  }

  private fingerprint(u: User, lines: Line[]) {
    const { subtotal, discount } = this.price(u, lines)
    return createHash('sha256').update(JSON.stringify([lines.map(l => [l.dish.id, l.quantity, l.dish.price]), subtotal, discount, u.address, u.lat, u.lng, u.diet, u.allergens, u.budget])).digest('hex')
  }

  private price(u: User, lines: Line[]) {
    const subtotal = lines.reduce((n, l) => n + l.dish.price * l.quantity, 0)
    const offer = u.offers_enabled && lines.length ? this.catalog.offers.get(lines[0]!.dish.restaurant_id) : undefined
    const covered = offer?.dish_ids ? lines.filter(l => offer.dish_ids!.includes(l.dish.id)).reduce((n, l) => n + l.dish.price * l.quantity, 0) : subtotal
    const discount = covered ? offerDiscount(offer, covered) : 0
    return { subtotal, discount, total: subtotal - discount }
  }

  private summary(r: Restaurant, u: User) {
    const offer = u.offers_enabled ? this.catalog.offers.get(r.id) : undefined
    const far = r.city !== u.city
    return {
      restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band, is_open: r.is_open, open_hours: r.open_hours,
      travel_minutes: far ? null : travelMinutes(r, u),
      offer: offer ? `${offer.percent}% off${offer.dish_ids ? ' selected dishes' : ''} from ₹${offer.min_subtotal}, up to ₹${offer.max_discount}` : null,
    }
  }

  private dishView(d: Dish, travel: number | null) {
    return { dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level, allergens: d.allergens, rating: d.rating, eta_minutes: travel === null ? null : d.prep_minutes + travel }
  }

  private cartView(u: User, lines: Line[]) {
    const { subtotal, discount, total } = this.price(u, lines)
    const r = lines[0] && this.restaurant(lines[0].dish.restaurant_id)
    return {
      restaurant: r ? { restaurant_id: r.id, name: r.name } : null,
      items: lines.map(l => ({ dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price, line_total: l.dish.price * l.quantity })),
      subtotal, discount, total,
      eta_minutes: r ? travelMinutes(r, u) + Math.max(...lines.map(l => l.dish.prep_minutes)) : null,
      delivery_address: u.address,
      budget: u.budget,
      over_budget_by: u.budget && total > u.budget ? total - u.budget : 0,
    }
  }

  private async orderView(sql: Sql, userId: string, orderId?: string) {
    const { rows: [o] } = await sql.query<OrderRow>(
      `SELECT o.*,${SEEN} FROM orders o LEFT JOIN deliveries d ON d.order_id=o.id WHERE o.user_id=$1 ${orderId ? 'AND o.id=$2' : ''} ORDER BY o.placed_at DESC LIMIT 1`, orderId ? [userId, orderId] : [userId])
    if (!o) throw new AppError('order_not_found', orderId ? `You have no order ${orderId}.` : 'You have no orders yet.', 404)
    const { rows: items } = await sql.query<{ dish_id: string; name: string; unit_price: number; quantity: number }>('SELECT dish_id,name,unit_price,quantity FROM order_items WHERE order_id=$1 ORDER BY dish_id', [o.id])
    const { status, minutes_left } = this.progress(o)
    return {
      order_id: o.id, status, restaurant: { restaurant_id: o.restaurant_id, name: this.restaurant(o.restaurant_id).name },
      items: items.map(i => ({ ...i, line_total: i.unit_price * i.quantity })),
      subtotal: o.subtotal, discount: o.discount, total: o.total, delivery_address: o.address,
      placed_at: o.placed_at.toISOString(),
      minutes_left,
      can_cancel: ['PLACED', 'ACCEPTED', 'PREPARING'].includes(status),
      rider: status === 'OUT_FOR_DELIVERY' && o.lat !== null && o.lng !== null ? { ...riderAt(o, this.restaurant(o.restaurant_id), { lat: o.lat, lng: o.lng }, this.now()), minutes_away: minutes_left } : null,
    }
  }
}

/** Where the rider's phone is, if it shares that. Otherwise a pretend rider, as far along the straight line to the user as the delivery time says. */
function riderAt(o: OrderRow, from: { lat: number; lng: number }, to: { lat: number; lng: number }, now: Date) {
  const part = Math.min(1, (now.getTime() - o.out_at.getTime()) / Math.max(1, (o.live_eta ?? o.delivered_at).getTime() - o.out_at.getTime()))
  const real = !!o.seen_at, spot = real ? { lat: o.seen_lat!, lng: o.seen_lng! } : { lat: from.lat + (to.lat - from.lat) * part, lng: from.lng + (to.lng - from.lng) * part }
  return {
    simulated: !real, seen_minutes_ago: o.seen_at ? Math.max(0, Math.floor((now.getTime() - o.seen_at.getTime()) / 60_000)) : null, lat: Number(spot.lat.toFixed(5)), lng: Number(spot.lng.toFixed(5)), distance_km: Number(distanceKm(spot, to).toFixed(1)),
    from: { lat: from.lat, lng: from.lng }, to,
  }
}

/** Status is worked out from the clock, so it survives restarts and needs no background job. */
function statusAt(o: OrderRow, now: Date): Status {
  if (o.cancelled_at) return 'CANCELLED'
  if (now >= o.delivered_at) return 'DELIVERED'
  if (now >= o.out_at) return 'OUT_FOR_DELIVERY'
  if (now >= o.preparing_at) return 'PREPARING'
  if (now >= o.accepted_at) return 'ACCEPTED'
  return 'PLACED'
}

/** Uses the price before discounts, so an offer can never bring a large order under the limit. */
function secondLookReasons(cart: { subtotal: number; total: number; budget: number | null; over_budget_by: number }): string[] {
  const why = []
  if (cart.subtotal > LARGE_ORDER) why.push(`the order is ₹${cart.subtotal}, above ₹${LARGE_ORDER}`)
  if (cart.over_budget_by) why.push(`the total of ₹${cart.total} is ₹${cart.over_budget_by} over the ₹${cart.budget} budget`)
  return why
}
