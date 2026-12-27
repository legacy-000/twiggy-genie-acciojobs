import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Partners } from '../src/partners.ts'
import { startServer, type Server } from './helpers.ts'

let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())
const cookieOf = (r: Response) => ({ cookie: r.headers.get('set-cookie')!.split(';')[0]! })
const json = async (r: Response | Promise<Response>) => (await r).json() as any
const register = (kind: string, email: string, rest: object) => s.post(`/api/partner/${kind}`, { name: 'Test Person', email, password: 'long enough', ...rest })
const board = (h: Record<string, string>) => json(fetch(`${s.url}/api/partner`, { headers: h }))

test('an order reaches its own restaurant and rider, and nobody else', async () => {
  const r = await register('restaurant', 'm1@example.com', { restaurant_id: 'R085' })
  assert.equal(r.status, 201)
  const mine = cookieOf(r), other = cookieOf(await register('restaurant', 'm2@example.com', { restaurant_id: 'R001' }))
  const { invite } = await board(mine)
  const rider = cookieOf(await register('rider', 'r1@example.com', { code: invite })), idle = cookieOf(await register('rider', 'r2@example.com', { code: invite }))

  const signup = await s.post('/api/auth/signup', { email: 'secret@example.com', password: 'long enough', name: 'Asha Private', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address: '77 Hidden Lane' }), customer = cookieOf(signup)
  await s.post('/api/cart/items', { dish_id: 'D2114', quantity: 2 }, customer)
  const { confirmation_id } = await json(s.post('/api/cart/preview', {}, customer)), { order } = await json(s.post('/api/orders', { confirmation_id }, customer))

  const seen = await board(mine)
  assert.deepEqual([seen.orders[0].order_id, seen.orders[0].customer, seen.orders[0].items[0].quantity, seen.orders[0].total], [order.order_id, 'Asha', 2, order.total])
  assert.ok(!/Private|Hidden Lane|secret@|peanut/i.test(JSON.stringify(seen))) // nothing private crosses over
  assert.equal((await board(other)).orders.length, 0)
  assert.deepEqual((await board(rider)).orders.map((o: any) => [o.order_id, o.rider_id]), [[order.order_id, null]]) // waiting for anyone

  const riderId = seen.riders[0].id, path = `/api/partner/orders/${order.order_id}/rider`
  assert.equal((await s.post(path, { rider_id: riderId }, other)).status, 404)
  assert.equal((await s.post(path, { rider_id: riderId }, rider)).status, 403)
  assert.equal((await s.post(path, { rider_id: riderId }, mine)).status, 204)
  const counts = await Promise.all([rider, idle].map(async h => (await board(h)).orders.length))
  assert.deepEqual(counts.sort(), [0, 1])
  assert.equal((await board(rider)).invite, null)
  s.skip(60)
  assert.equal((await board(mine)).orders[0].status, 'PREPARING') // a person has it, so the clock no longer delivers it
})

test('staff and customer logins do not mix, and a restaurant has one manager', async () => {
  assert.equal((await register('restaurant', 'm3@example.com', { restaurant_id: 'R085' })).status, 409)
  assert.equal((await register('rider', 'r3@example.com', { code: 'nope' })).status, 404)
  const { restaurants } = await json(fetch(`${s.url}/api/partner/restaurants?q=sweet corner 85`))
  assert.deepEqual(restaurants, [])
  const r = await s.post('/api/partner/login', { email: 'm1@example.com', password: 'long enough' }), token = cookieOf(r).cookie.split('=')[1]
  assert.equal(r.status, 200)
  for (const headers of [{ cookie: `twiggy_session=${token}` }, { Authorization: `Bearer ${token}` }] as Record<string, string>[]) assert.equal((await fetch(`${s.url}/api/cart`, { headers })).status, 401)
  const customer = cookieOf(await s.post('/api/auth/signup', { email: 'c2@example.com', password: 'long enough', diet: 'veg', city: 'Pune', address: '12 MG Road' })).cookie.split('=')[1]
  assert.equal((await fetch(`${s.url}/api/partner`, { headers: { cookie: `twiggy_staff=${customer}` } })).status, 401)
  assert.equal((await s.post('/api/partner/login', { email: 'c2@example.com', password: 'long enough' })).status, 401)
})

test('the admin sees totals, nobody can register as one, and it holds no personal data', async () => {
  await new Partners(s.db, s.commerce).seedAdmin()
  const admin = cookieOf(await s.post('/api/partner/login', { email: 'admin@demo.test', password: 'twiggy-demo' })), { admin: m } = await board(admin)
  assert.deepEqual([m.orders, m.cancelled, m.sales, m.average_order], [1, 0, m.top[0].sales, m.sales])
  assert.deepEqual([m.stages, m.top[0].name, m.riders], [[{ status: 'PREPARING', n: 1 }], 'Sweet Corner 85', 2])
  assert.ok(!/Asha|Hidden|@|TG[A-Z0-9]{8}/.test(JSON.stringify(m)))
  assert.equal((await s.post('/api/partner/orders/TG22222222/rider', { rider_id: crypto.randomUUID() }, admin)).status, 403)
  assert.equal((await register('admin', 'a@example.com', {})).status, 404)
  const manager = cookieOf(await s.post('/api/partner/login', { email: 'm1@example.com', password: 'long enough' }))
  assert.equal((await board(manager)).admin, undefined)
})
