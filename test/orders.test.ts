import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer, type Server } from './helpers.ts'

let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())
const DOSA = 'D2114', VADA = 'D2109' // both ₹272 at R085, Bengaluru, open

test('search, cart, preview, place, track: prices and delivery time add up', async () => {
  const { call } = await s.shopper()
  const cart = await call('add_to_cart', { dish_id: DOSA, quantity: 2 })
  assert.equal(cart.total, 544)
  await call('add_to_cart', { dish_id: VADA })
  const p = await call('preview_order')
  assert.deepEqual([p.subtotal, p.discount, p.total, p.needs_second_confirmation], [816, 0, 816, false])
  // R085 (12.90899, 77.65...) is measured from the city centre at 3 min/km; the slowest dish takes 25 min
  const travel = s.commerce.catalog.restaurants.get('R085')!
  const km = Math.hypot((travel.lat - 12.9716) * 111.2, (travel.lng - 77.5946) * 111.2 * Math.cos((12.97 * Math.PI) / 180))
  assert.ok(Math.abs(p.eta_minutes - (25 + km * 3)) <= 1.1, `eta ${p.eta_minutes}, distance ${km}`)
  const placed = await call('place_order', { confirmation_id: p.confirmation_id })
  assert.equal(placed.status, 'placed')
  assert.equal(placed.order.total, 816)
  assert.equal((await call('track_order')).order_id, placed.order.order_id)
  assert.equal((await call('view_cart')).items.length, 0)
})

test('"make it two" sets the quantity, and 0 removes the dish', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: DOSA })
  assert.equal((await call('add_to_cart', { dish_id: DOSA, quantity: 2, mode: 'set' })).items[0].quantity, 2)
  assert.equal((await call('add_to_cart', { dish_id: DOSA, quantity: 0, mode: 'set' })).items.length, 0)
  assert.equal((await call('preview_order')).error.code, 'cart_empty')
})

test('place_order refuses missing, invented, reused, expired and stale confirmations', async () => {
  const { call } = await s.shopper()
  const place = async (id: string) => (await call('place_order', { confirmation_id: id })).error?.code
  await call('add_to_cart', { dish_id: DOSA })
  assert.equal((await call('place_order')).error.code, 'rejected_by_schema')
  assert.equal(await place('conf_made_up'), 'invalid_confirmation')

  const before = await call('preview_order')
  await call('add_to_cart', { dish_id: VADA })
  assert.equal(await place(before.confirmation_id), 'confirmation_expired', 'cart grew')
  await call('add_to_cart', { dish_id: VADA, quantity: 0, mode: 'set' })
  assert.equal(await place(before.confirmation_id), 'confirmation_expired', 'changing the cart back does not revive it')

  const old = await call('preview_order')
  s.skip(10)
  assert.equal(await place(old.confirmation_id), 'confirmation_expired', 'ten minutes passed')

  const good = await call('preview_order')
  assert.equal((await call('place_order', { confirmation_id: good.confirmation_id })).status, 'placed')
  await call('add_to_cart', { dish_id: DOSA })
  assert.equal(await place(good.confirmation_id), 'confirmation_used')
})

test('ten simultaneous place_order calls create one order', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: DOSA })
  const { confirmation_id } = await call('preview_order')
  const all = await Promise.all(Array.from({ length: 10 }, () => call('place_order', { confirmation_id })))
  assert.equal(all.filter(r => r.status === 'placed').length, 1)
  const { rows } = await s.db.query('SELECT count(*)::int AS n FROM orders WHERE confirmation_id=$1', [confirmation_id])
  assert.equal(rows[0].n, 1)
})

test('an order above ₹2,000 needs a second, separate confirmation', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: DOSA, quantity: 8 }) // ₹2,176
  const p = await call('preview_order')
  assert.equal(p.needs_second_confirmation, true)
  const first = await call('place_order', { confirmation_id: p.confirmation_id })
  assert.equal(first.status, 'needs_second_confirmation')
  assert.equal(first.order, undefined)
  assert.equal((await call('track_order')).error.code, 'order_not_found')
  assert.equal((await call('place_order', { confirmation_id: p.confirmation_id })).error.code, 'confirmation_used')
  assert.equal((await call('place_order', { confirmation_id: first.confirmation_id })).status, 'placed')
})

test('going over budget needs a second confirmation; exactly on budget does not', async () => {
  for (const [budget, status] of [[271, 'needs_second_confirmation'], [272, 'placed']] as const) {
    const { call } = await s.shopper({ budget })
    await call('add_to_cart', { dish_id: DOSA })
    const p = await call('preview_order')
    assert.equal(p.over_budget_by, 272 - budget)
    assert.equal((await call('place_order', { confirmation_id: p.confirmation_id })).status, status)
  }
})

test('offers are applied, but cannot sneak an order under the ₹2,000 check', async () => {
  const { call, bearer } = await s.shopper()
  const id = ((await (await fetch(s.url + '/api/me', { headers: { Authorization: `Bearer ${bearer}` } })).json()) as any).user.id
  await s.db.query('UPDATE users SET offers_enabled=true WHERE id=$1', [id])
  assert.equal((await call('add_to_cart', { dish_id: DOSA, quantity: 2 })).discount, 108) // 20% of 544
  await call('add_to_cart', { dish_id: 'D2716', quantity: 15, replace_cart: true }) // 15 × ₹138 = ₹2,070, less ₹80
  const p = await call('preview_order')
  assert.deepEqual([p.subtotal, p.total, p.needs_second_confirmation], [2070, 1990, true])
})

test('closed restaurants, other cities and mixed carts are refused', async () => {
  const { call } = await s.shopper({ diet: 'nonveg' })
  const closed = [...s.commerce.catalog.restaurants.values()].find(r => !r.is_open && r.city === 'Bengaluru')!
  assert.equal((await call('add_to_cart', { dish_id: s.commerce.catalog.menus.get(closed.id)![0]!.id })).error.code, 'restaurant_closed')
  const mumbai = [...s.commerce.catalog.restaurants.values()].find(r => r.is_open && r.city === 'Mumbai')!
  assert.equal((await call('add_to_cart', { dish_id: s.commerce.catalog.menus.get(mumbai.id)![0]!.id })).error.code, 'out_of_area')
  await call('add_to_cart', { dish_id: DOSA })
  assert.equal((await call('add_to_cart', { dish_id: 'D2716' })).error.code, 'different_restaurant')
  assert.equal((await call('add_to_cart', { dish_id: 'D2716', replace_cart: true })).items.length, 1)
})

test('a restaurant that closes after the preview cannot take the order', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: DOSA })
  const { confirmation_id } = await call('preview_order')
  await s.db.query(`UPDATE restaurants SET is_open=false WHERE id='R085'`)
  try { assert.equal((await call('place_order', { confirmation_id })).error.code, 'restaurant_closed') }
  finally { await s.db.query(`UPDATE restaurants SET is_open=true WHERE id='R085'`) }
})

test('orders move through every status, can be cancelled until dispatch, and take one feedback', async () => {
  const { call } = await s.shopper()
  const order = async () => {
    await call('add_to_cart', { dish_id: DOSA })
    return (await call('place_order', { confirmation_id: (await call('preview_order')).confirmation_id })).order.order_id
  }
  const first = await order()
  assert.equal((await call('cancel_order', { order_id: first })).status, 'CANCELLED')
  assert.equal((await call('cancel_order', { order_id: first })).error.code, 'already_cancelled')

  const id = await order(), seen = [(await call('track_order')).status]
  assert.equal((await call('submit_feedback', { order_id: id, rating: 5 })).error.code, 'not_delivered')
  for (let i = 0; i < 200 && seen.at(-1) !== 'DELIVERED'; i++) {
    s.skip(0.05)
    const now = (await call('track_order', { order_id: id })).status
    if (now !== seen.at(-1)) seen.push(now)
    if (now === 'OUT_FOR_DELIVERY') assert.equal((await call('cancel_order', { order_id: id })).error.code, 'too_late_to_cancel')
  }
  assert.deepEqual(seen, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'])
  assert.match((await call('submit_feedback', { order_id: id, rating: 1, issues: ['allergy_concern'] })).message, /112/)
  assert.equal((await call('submit_feedback', { order_id: id, rating: 5 })).error.code, 'feedback_exists')
})

test('order updates are pushed as they happen, to the owner only', async () => {
  const login = async (email: string) => {
    const r = await s.post('/api/auth/signup', { email, password: 'long enough', diet: 'veg', city: 'Bengaluru', address: '12 MG Road' })
    return { cookie: r.headers.get('set-cookie')!.split(';')[0]! }
  }
  const mine = await login('push@example.com'), other = await login('push2@example.com')
  await s.post('/api/cart/items', { dish_id: DOSA }, mine)
  const { confirmation_id } = await (await s.post('/api/cart/preview', {}, mine)).json() as any
  const { order } = await (await s.post('/api/orders', { confirmation_id }, mine)).json() as any
  const url = `${s.url}/api/orders/${order.order_id}/events`
  assert.equal((await fetch(url, { headers: other })).status, 404)
  assert.equal((await fetch(url)).status, 401)

  const res = await fetch(url, { headers: mine, signal: AbortSignal.timeout(10_000) })
  assert.match(res.headers.get('content-type')!, /text\/event-stream/)
  const seen: string[] = []
  let text = '', cancelled = false
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
    text += chunk
    seen.splice(0, seen.length, ...[...text.matchAll(/^data: (.*)$/gm)].map(m => JSON.parse(m[1]!).status))
    if (seen.length && !cancelled) { cancelled = true; await s.post(`/api/orders/${order.order_id}/cancel`, {}, mine) }
  }
  assert.deepEqual([seen[0], seen.at(-1)], ['PLACED', 'CANCELLED']) // and the stream ended by itself
})

test('the simulated rider sets off when the food is ready and gets closer until delivery', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: DOSA })
  const { order } = await call('place_order', { confirmation_id: (await call('preview_order')).confirmation_id })
  assert.equal(order.rider, null)
  const far: number[] = []
  let now = order
  for (let i = 0; i < 400 && now.status !== 'DELIVERED'; i++) {
    s.skip(0.05)
    now = await call('track_order')
    assert.equal(!!now.rider, now.status === 'OUT_FOR_DELIVERY')
    if (now.rider) { far.push(now.rider.distance_km); assert.deepEqual([now.rider.simulated, now.rider.minutes_away], [true, now.minutes_left]) }
  }
  assert.ok(far.length > 5 && far[0]! > far.at(-1)! && far.at(-1)! < 1, far.join())
  assert.deepEqual(far, far.toSorted((a, b) => b - a))
})

test('a complaint gets a number, is saved once, and never promises money', async () => {
  const { call } = await s.shopper()
  assert.equal((await call('file_complaint', { issue: 'cold' })).error.code, 'order_not_found')
  await call('add_to_cart', { dish_id: DOSA })
  await call('place_order', { confirmation_id: (await call('preview_order')).confirmation_id })
  const first = await call('file_complaint', { issue: 'cold', details: 'The dosa was cold' })
  assert.match(first.complaint.complaint_id, /^TC\d{6}$/)
  assert.match(first.message, /no refund/)
  const again = await call('file_complaint', { issue: 'cold' })
  assert.deepEqual([again.already_recorded, again.complaint.complaint_id], [true, first.complaint.complaint_id])
  assert.match((await call('file_complaint', { issue: 'allergy_concern' })).message, /112/)
  assert.deepEqual((await call('list_complaints')).complaints.map((c: any) => [c.issue, c.status]).sort(), [['allergy_concern', 'RECORDED'], ['cold', 'RECORDED']])
})
