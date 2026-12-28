import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { distanceKm } from '../src/catalog.ts'
import { NEARBY_KM } from '../src/deliveries.ts'
import { startServer, type Server } from './helpers.ts'

type H = Record<string, string>
let s: Server, manager: H, riders: H[]
const cookieOf = (r: Response): H => ({ cookie: r.headers.get('set-cookie')!.split(';')[0]! })
const json = async (r: Response | Promise<Response>) => (await r).json() as any
const board = (h: H) => json(fetch(`${s.url}/api/partner`, { headers: h }))
const act = async (h: H, id: string, action: string, body = {}) => (await s.post(`/api/partner/orders/${id}/${action}`, body, h)).status
let n = 0
async function order() {
  const customer = cookieOf(await s.post('/api/auth/signup', { email: `c${n++}@example.com`, password: 'long enough', name: 'Asha Rao', diet: 'veg', city: 'Bengaluru', address: '77 Hidden Lane' }))
  await s.post('/api/cart/items', { dish_id: 'D2114', quantity: 1 }, customer)
  const { confirmation_id } = await json(s.post('/api/cart/preview', {}, customer)), { order: o } = await json(s.post('/api/orders', { confirmation_id }, customer))
  return { id: o.order_id as string, customer }
}
/** The first message of the customer's live stream. */
async function live(id: string, customer: H) {
  const stop = new AbortController(), r = await fetch(`${s.url}/api/orders/${id}/events`, { headers: customer, signal: stop.signal })
  const { value } = await r.body!.getReader().read()
  stop.abort()
  return JSON.parse(new TextDecoder().decode(value).split('\n')[0]!.slice(6))
}
const wrong = (code: string) => (code === '0000' ? '1111' : '0000')

before(async () => {
  s = await startServer()
  manager = cookieOf(await s.post('/api/partner/restaurant', { name: 'Meera', email: 'm@example.com', password: 'long enough', restaurant_id: 'R085' }))
  const { invite } = await board(manager)
  riders = await Promise.all([0, 1, 2, 3, 4].map(async i => cookieOf(await s.post('/api/partner/rider', { name: `Rider ${i}`, email: `r${i}@example.com`, password: 'long enough', code: invite }))))
})
after(() => s.stop())

test('five riders tap at once and exactly one gets the order; one rider cannot take two', async () => {
  const [a, b, c] = [await order(), await order(), await order()]
  const got = await Promise.all(riders.map(r => act(r, a.id, 'take')))
  assert.deepEqual([...got].sort(), [204, 409, 409, 409, 409])
  const free = riders[got.indexOf(409)]!
  assert.deepEqual((await Promise.all([act(free, b.id, 'take'), act(free, c.id, 'take')])).sort(), [204, 409])
  assert.equal((await s.db.query('SELECT 1 FROM deliveries')).rows.length, 2)
  for (const r of [riders[got.indexOf(204)]!, free]) for (const o of (await board(r)).orders.filter((o: any) => o.rider_id)) assert.equal(await act(r, o.order_id, 'release'), 204)
})

test('pickup and delivery each need the other side\'s code, and every step is in the log', async () => {
  const { id, customer } = await order(), [me, other] = [riders[0]!, riders[1]!]
  assert.equal(await act(me, id, 'take'), 204)
  assert.equal(await act(me, id, 'take'), 204) // a double tap is harmless
  const mine = (await board(me)).orders.find((o: any) => o.order_id === id), pickup = (await board(manager)).orders.find((o: any) => o.order_id === id).pickup_code
  assert.deepEqual([mine.pickup_code, mine.log], [null, []]) // the rider has to ask for it
  const before = await live(id, customer), drop = before.delivery.code
  assert.deepEqual([before.delivery.rider, before.status === 'DELIVERED'], ['Rider', false])
  assert.ok(!JSON.stringify(await board(manager)).includes(`"${drop}"`) || drop === pickup)
  assert.equal(await act(me, id, 'deliver', { code: drop }), 409) // not picked up yet
  assert.equal(await act(other, id, 'pickup', { code: pickup }), 403)
  assert.equal(await act(me, id, 'pickup', { code: wrong(pickup) }), 409)
  assert.deepEqual((await Promise.all([1, 2].map(() => act(me, id, 'pickup', { code: pickup })))).sort(), [204, 409]) // only once
  assert.equal(await act(me, id, 'release'), 409)
  assert.equal((await s.post(`/api/orders/${id}/cancel`, {}, customer)).status, 409)
  s.skip(120)
  assert.equal((await live(id, customer)).status, 'OUT_FOR_DELIVERY') // time alone never delivers it
  assert.equal(await act(me, id, 'deliver', { code: wrong(drop) }), 409)
  assert.equal(await act(me, id, 'deliver', { code: drop }), 204)
  assert.equal((await json(fetch(`${s.url}/api/orders/${id}`, { headers: customer }))).status, 'DELIVERED')
  const log = (await board(manager)).orders.find((o: any) => o.order_id === id).log
  assert.deepEqual(log.map((l: any) => [l.event, l.by]), [['placed', 'Customer'], ['taken', 'Rider 0'], ['wrong_pickup_code', 'Rider 0'], ['picked_up', 'Rider 0'], ['wrong_delivery_code', 'Rider 0'], ['delivered', 'Rider 0']])
  assert.ok(log.every((l: any, i: number) => !i || l.at >= log[i - 1].at))
  for (const sql of ["UPDATE audit_log SET event='x'", 'DELETE FROM audit_log']) await assert.rejects(s.db.query(sql), /cannot be changed/)
})

test('the customer sees the real position of the rider, only while the food is on its way', async () => {
  const { id, customer } = await order(), [me, other] = [riders[3]!, riders[4]!], there = { lat: 12.96, lng: 77.6 }
  await act(me, id, 'take')
  assert.equal(await act(me, id, 'position', there), 409, 'not before pickup')
  const pickup = (await board(manager)).orders.find((o: any) => o.order_id === id).pickup_code
  await act(me, id, 'pickup', { code: pickup })
  const before = await live(id, customer)
  assert.deepEqual([before.rider.simulated, before.rider.seen_minutes_ago], [true, null])
  assert.equal(await act(me, id, 'position', there), 204)
  const now = await live(id, customer)
  assert.deepEqual([now.rider.simulated, now.rider.lat, now.rider.lng, now.rider.seen_minutes_ago], [false, 12.96, 77.6, 0])
  assert.equal(now.rider.minutes_away, now.minutes_left)
  assert.equal(now.minutes_left, Math.ceil(now.rider.distance_km * 3)) // real minutes, not the demo's fast ones
  assert.equal(await act(other, id, 'position', there), 409, 'another rider cannot move it')
  assert.equal(await act(customer, id, 'position', there), 401)
  assert.equal(await act(me, id, 'position', { lat: 19.07, lng: 72.87 }), 409, 'Mumbai is not on the way')
  assert.equal(await act(me, id, 'position', { lat: 200, lng: 0 }), 400)
  s.skip(5)
  const later = await live(id, customer)
  assert.deepEqual([later.rider.lat, later.rider.seen_minutes_ago], [12.96, 5], 'a lost signal shows its age instead of a guess')
  assert.ok(!JSON.stringify([await board(manager), await board(me)]).includes('12.96'))
  assert.equal(await act(me, id, 'deliver', { code: now.delivery.code }), 204)
  assert.equal(await act(me, id, 'position', there), 409, 'not after the door')
  const { rows: [kept] } = await s.db.query('SELECT seen_lat,seen_lng,seen_at FROM deliveries WHERE order_id=$1', [id])
  assert.deepEqual(kept, { seen_lat: null, seen_lng: null, seen_at: null })
})

test('a demo order someone left behind does not block the shared demo rider for long', async () => {
  await s.db.query("UPDATE staff SET email='rider@demo.test' WHERE email='r4@example.com'")
  const demo = riders[4]!, [old, soon] = [await order(), await order()]
  assert.equal(await act(demo, old.id, 'take'), 204)
  assert.equal(await act(demo, soon.id, 'take'), 409, 'still busy at first')
  s.skip(11)
  const late = await order()
  assert.equal(await act(demo, late.id, 'take'), 204)
  assert.equal((await json(fetch(`${s.url}/api/orders/${old.id}`, { headers: old.customer }))).status, 'DELIVERED')
  assert.equal(await act(demo, late.id, 'release'), 204)
})

test('five wrong tries replace the code', async () => {
  const { id, customer } = await order(), me = riders[2]!
  await act(me, id, 'take')
  const { rows: [old] } = await s.db.query<{ pickup_code: string }>('SELECT pickup_code FROM deliveries WHERE order_id=$1', [id])
  await s.db.query("UPDATE deliveries SET pickup_code='none' WHERE order_id=$1", [id])
  for (let i = 0; i < 5; i++) assert.equal(await act(me, id, 'pickup', { code: old!.pickup_code }), 409)
  const { rows: [now] } = await s.db.query<{ pickup_code: string; tries: number }>('SELECT pickup_code,tries FROM deliveries WHERE order_id=$1', [id])
  assert.match(now!.pickup_code, /^\d{4}$/)
  assert.equal(now!.tries, 0)
  assert.equal((await s.post(`/api/orders/${id}/cancel`, {}, customer)).status, 200)
  assert.equal(await act(me, id, 'pickup', { code: now!.pickup_code }), 409) // cancelled food is not handed over
})

test('cancelling and picking up at the same moment: exactly one wins', async () => {
  for (const me of [riders[3]!, riders[4]!]) {
    const { id, customer } = await order()
    await act(me, id, 'take')
    const { rows: [d] } = await s.db.query<{ pickup_code: string }>('SELECT pickup_code FROM deliveries WHERE order_id=$1', [id])
    const [picked, cancelled] = await Promise.all([act(me, id, 'pickup', { code: d!.pickup_code }), s.post(`/api/orders/${id}/cancel`, {}, customer).then(r => r.status)])
    assert.deepEqual([picked === 204, cancelled === 200].sort(), [false, true])
  }
})

test('orders from automated tests are left to the simulator', async () => {
  const { call } = await s.shopper()
  await call('add_to_cart', { dish_id: 'D2114', quantity: 1 })
  const { confirmation_id } = await call('preview_order'), { order: o } = await call('place_order', { confirmation_id })
  const free = await s.db.query<{ id: string }>("SELECT id FROM staff WHERE email='r2@example.com'")
  assert.equal(await act(riders[2]!, o.order_id, 'take'), 409)
  assert.equal(await act(manager, o.order_id, 'rider', { rider_id: free.rows[0]!.id }), 409)
  assert.ok(!(await board(riders[2]!)).orders.some((x: any) => x.order_id === o.order_id))
  s.skip(60)
  assert.equal((await call('track_order', { order_id: o.order_id })).status, 'DELIVERED')
})

test('nearby riders are offered the order too, and far ones, or other cities, are not', async () => {
  const { catalog } = s.commerce, home = catalog.restaurants.get('R085')!, rest = [...catalog.restaurants.values()].filter(r => r !== home)
  const close = rest.find(r => r.city === home.city && distanceKm(r, home) <= NEARBY_KM)!, far = rest.find(r => r.city === home.city && distanceKm(r, home) > NEARBY_KM)!, away = rest.find(r => r.city !== home.city)!
  const staffAt = async (id: string) => {
    const boss = cookieOf(await s.post('/api/partner/restaurant', { name: 'Boss', email: `${id}m@example.com`, password: 'long enough', restaurant_id: id }))
    return { boss, rider: cookieOf(await s.post('/api/partner/rider', { name: `From ${id}`, email: `${id}r@example.com`, password: 'long enough', code: (await board(boss)).invite })) }
  }
  const [a, b, c] = [await staffAt(close.id), await staffAt(far.id), await staffAt(away.id)], { id, customer } = await order()
  const seen = async (h: H) => (await board(h)).orders.find((o: any) => o.order_id === id)
  const offer = await seen(a.rider)
  assert.deepEqual([offer.from.name, offer.customer, offer.from.km <= NEARBY_KM], [home.name, 'Customer', true])
  for (const x of [b, c]) { assert.equal(await seen(x.rider), undefined); assert.equal(await act(x.rider, id, 'take'), 404) }
  assert.equal(await seen(a.boss), undefined, 'the other restaurant never sees it')
  assert.equal(await act(a.boss, id, 'rider', { rider_id: offer.order_id }), 400)
  // Riders of both restaurants tap at the same moment
  const both = [riders[0]!, a.rider], got = await Promise.all(both.map(r => act(r, id, 'take')))
  assert.deepEqual([...got].sort(), [204, 409])
  if (got[0] === 204) { await act(riders[0]!, id, 'release'); assert.equal(await act(a.rider, id, 'take'), 204) }
  assert.equal((await seen(a.rider)).customer, 'Asha')
  assert.equal(await seen(riders[0]!), undefined, 'gone for the others')
  const { pickup_code } = await seen(manager), { delivery } = await live(id, customer)
  assert.equal(await act(a.rider, id, 'pickup', { code: pickup_code }), 204)
  assert.equal(await act(a.rider, id, 'deliver', { code: delivery.code }), 204)
})

test('a rider can register without a restaurant and work around their own area', async () => {
  const home = s.commerce.catalog.restaurants.get('R085')!, join = (email: string, more: object) => s.post('/api/partner/rider', { name: 'Solo', email, password: 'long enough', ...more })
  assert.equal((await join('none@example.com', {})).status, 400, 'an area is needed')
  assert.equal((await join('far@example.com', { city: 'Bengaluru', lat: 19.07, lng: 72.87 })).status, 400, 'Mumbai is not in Bengaluru')
  const solo = cookieOf(await join('solo@example.com', { city: 'Bengaluru', lat: home.lat + 0.01, lng: home.lng, code: '' })), pune = cookieOf(await join('pune@example.com', { city: 'Pune' })), { id, customer } = await order()
  const seen = async (h: H) => (await board(h)).orders.find((o: any) => o.order_id === id)
  const b = await board(solo)
  assert.deepEqual([b.restaurant, b.city, b.me.role, b.invite, b.riders], [null, 'Bengaluru', 'rider', null, []])
  assert.deepEqual((await seen(solo)).from, { name: home.name, km: 1.1 })
  assert.equal((await seen(solo)).customer, 'Customer')
  assert.equal(await seen(pune), undefined)
  assert.equal(await act(pune, id, 'take'), 404)
  // Nothing of the restaurant's own is open to them
  for (const path of ['menu', 'reviews']) assert.equal((await fetch(`${s.url}/api/partner/${path}`, { headers: solo })).status, 403)
  const { rows: [row] } = await s.db.query<{ id: string }>("SELECT id FROM staff WHERE email='solo@example.com'")
  assert.equal(await act(manager, id, 'rider', { rider_id: row!.id }), 404, 'a manager can only choose their own riders')
  assert.equal(await act(solo, id, 'rider', { rider_id: row!.id }), 403)
  assert.equal(await act(solo, id, 'take'), 204)
  const pickup = (await seen(manager)).pickup_code, { delivery } = await live(id, customer)
  assert.equal(await act(solo, id, 'pickup', { code: pickup }), 204)
  assert.equal(await act(solo, id, 'position', { lat: 12.96, lng: 77.6 }), 204)
  assert.equal(await act(solo, id, 'deliver', { code: delivery.code }), 204)
  // Moving changes what they see
  const move = (h: H, to: object) => fetch(`${s.url}/api/partner/area`, { method: 'PUT', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(to) }).then(r => r.status), next = await order()
  assert.ok((await board(solo)).orders.some((o: any) => o.order_id === next.id))
  assert.equal(await move(solo, { city: 'Pune' }), 204)
  assert.ok(!(await board(solo)).orders.some((o: any) => o.order_id === next.id))
  assert.deepEqual([await move(riders[0]!, { city: 'Pune' }), await move({}, { city: 'Pune' })], [409, 401])
})

test('only the rider carrying the food sees the address, from pickup to the door', async () => {
  const { id, customer } = await order(), [me, other] = [riders[0]!, riders[1]!], where = '77 Hidden Lane'
  const shown = async (h: H) => JSON.stringify(await board(h)).includes(where), mine = async () => (await board(me)).orders.find((o: any) => o.order_id === id).to
  assert.deepEqual([await shown(me), await shown(manager)], [false, false])
  await act(me, id, 'take')
  assert.equal(await mine(), null, 'accepting is not enough')
  await act(me, id, 'pickup', { code: (await board(manager)).orders.find((o: any) => o.order_id === id).pickup_code })
  const to = await mine()
  assert.equal(to.address, '77 Hidden Lane, Bengaluru')
  assert.equal(new URL(to.map).searchParams.get('destination'), to.address) // typed only, so there is no exact spot
  assert.deepEqual([await shown(other), await shown(manager)], [false, false])
  await s.db.query('UPDATE orders SET lat=12.95,lng=77.61 WHERE id=$1', [id])
  assert.equal(new URL((await mine()).map).searchParams.get('destination'), '12.95,77.61')
  // With a public demo login, on either side, only demo customers are shown
  const as = (kind: string, email: string, now: string) => s.db.query(`UPDATE ${kind} SET email=$2 WHERE email=$1`, [email, now])
  await as('staff', 'm@example.com', 'm@demo.test'); assert.deepEqual(await mine(), { address: null, map: null }); await as('staff', 'm@demo.test', 'm@example.com')
  await as('staff', 'r0@example.com', 'r0@demo.test'); assert.deepEqual(await mine(), { address: null, map: null })
  await s.db.query("UPDATE users SET email='asha@demo.test' WHERE id=(SELECT user_id FROM orders WHERE id=$1)", [id]); assert.ok((await mine()).address)
  await as('staff', 'r0@demo.test', 'r0@example.com')
  await act(me, id, 'deliver', { code: (await live(id, customer)).delivery.code })
  assert.deepEqual([await mine(), await shown(me)], [null, false], 'gone after the handover')
})

test('a rider who takes an order and never comes does not hold it', async () => {
  const { id, customer } = await order(), me = riders[1]!
  assert.equal(await act(me, id, 'take'), 204)
  s.skip(14)
  assert.equal((await live(id, customer)).delivery.rider, 'Rider')
  assert.notEqual((await json(fetch(`${s.url}/api/orders/${id}`, { headers: customer }))).status, 'DELIVERED')
  s.skip(1.5)
  assert.equal((await live(id, customer)).delivery, null, 'the customer is not told to wait for them')
  s.skip(4)
  assert.equal((await json(fetch(`${s.url}/api/orders/${id}`, { headers: customer }))).status, 'DELIVERED')
  const next = await order()
  assert.equal(await act(me, next.id, 'take'), 204, 'and the rider is free again')
  assert.equal(await act(me, next.id, 'release'), 204)
})
