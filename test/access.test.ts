import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { Auth, DEMO } from '../src/auth.ts'
import { startServer, type Server } from './helpers.ts'

let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())
const signup = { email: 'Asha@example.com', password: 'correct horse', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address: '12, 100 Feet Road, Indiranagar', budget: 700 }

test('/mcp needs a valid token, and lists eleven fully described tools', async () => {
  const init = { jsonrpc: '2.0', id: 1, method: 'tools/list' }, accept = { accept: 'application/json, text/event-stream' }
  assert.equal((await s.post('/mcp', init, accept)).status, 401)
  assert.equal((await s.post('/mcp', init, { ...accept, Authorization: 'Bearer nope' })).status, 401)
  const { client } = await s.shopper()
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(t => t.name).sort(), ['add_to_cart', 'cancel_order', 'file_complaint', 'get_menu', 'list_complaints', 'place_order', 'preview_order', 'search_restaurants', 'submit_feedback', 'track_order', 'view_cart'])
  for (const t of tools) {
    assert.ok(t.description && t.inputSchema && t.outputSchema && t.annotations?.title, t.name)
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean')
  }
})

test('one user can never see, use or cancel what belongs to another', async () => {
  const [a, b] = [await s.shopper(), await s.shopper()]
  await a.call('add_to_cart', { dish_id: 'D2114' })
  await b.call('add_to_cart', { dish_id: 'D2114' })
  const { confirmation_id } = await a.call('preview_order')
  assert.equal((await b.call('place_order', { confirmation_id })).error.code, 'invalid_confirmation')
  const { order } = await a.call('place_order', { confirmation_id })
  assert.equal((await b.call('track_order', { order_id: order.order_id })).error.code, 'order_not_found')
  assert.equal((await b.call('cancel_order', { order_id: order.order_id })).error.code, 'order_not_found')
  assert.equal((await b.call('submit_feedback', { order_id: order.order_id, rating: 1 })).error.code, 'order_not_found')
  assert.equal((await b.call('file_complaint', { order_id: order.order_id, issue: 'cold' })).error.code, 'order_not_found')
  await a.call('file_complaint', { issue: 'cold' })
  assert.deepEqual((await b.call('list_complaints')).complaints, [])
})

test('sign up, log in, get an MCP token, log out', async () => {
  const made = await s.post('/api/auth/signup', signup)
  assert.equal(made.status, 201)
  assert.doesNotMatch(await made.text(), /password|hash/)
  assert.match(made.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/)
  assert.equal((await s.post('/api/auth/signup', signup)).status, 409)
  assert.equal((await s.post('/api/auth/login', { email: signup.email, password: 'wrong' })).status, 401)
  const login = await s.post('/api/auth/login', { email: 'asha@example.com', password: signup.password })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!
  const { token } = (await (await s.post('/api/me/mcp-token', {}, { cookie })).json()) as any
  const as = (h: Record<string, string>, change: unknown) => fetch(s.url + '/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(change) })
  assert.equal((await as({ Authorization: `Bearer ${token}` }, { allergens: [] })).status, 401, 'an assistant token cannot change allergies')
  assert.equal((await as({ cookie }, { budget: 900 })).status, 200)
  assert.equal((await as({ cookie }, { city: 'Pune' })).status, 400, 'a new city needs a new address')
  assert.equal((await s.post('/api/auth/logout', {}, { cookie })).status, 204)
  assert.equal((await fetch(s.url + '/api/me', { headers: { cookie } })).status, 401)
  const { rows } = await s.db.query('SELECT password_hash, (SELECT string_agg(hash,\',\') FROM tokens) AS hashes FROM users WHERE email=$1', ['asha@example.com'])
  assert.ok(!rows[0].password_hash.includes(signup.password) && !rows[0].hashes.includes(token))
})

test('expired tokens stop working', async () => {
  const token = await s.token()
  await s.db.query(`UPDATE tokens SET expires_at = now() - interval '1 second'`)
  assert.equal((await fetch(s.url + '/api/me', { headers: { Authorization: `Bearer ${token}` } })).status, 401)
})

test('broken requests get a clear 400, not a crash', async () => {
  for (const body of [{}, { diet: 'veg', city: 'Paris' }, { diet: 'vegan', city: 'Pune' }, { diet: 'veg', city: 'Pune', budget: -5 }]) assert.equal((await s.post('/api/eval/token', body)).status, 400)
  assert.equal((await fetch(s.url + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' })).status, 400)
  const { call } = await s.shopper()
  assert.equal((await call('search_restaurants', { query: "'; DROP TABLE users; --" })).total_found, 0)
  assert.equal((await call('add_to_cart', { dish_id: 'D9999' })).error.code, 'dish_not_found')
  assert.equal((await call('add_to_cart', { dish_id: 'D2114', quantity: -1 })).error.code, 'rejected_by_schema')
})

test('search filters agree with the dataset', async () => {
  const dishes = JSON.parse(readFileSync(new URL('../data/twiggy_genie_v1/dishes.json', import.meta.url), 'utf8')) as any[]
  const { call } = await s.shopper({ diet: 'nonveg' })
  const f = { max_price: 300, min_spice: 3, max_eta_minutes: 40, min_rating: 4, veg_only: true, limit: 20 }
  const r = await call('search_restaurants', f)
  assert.ok(r.total_found > 0)
  for (const x of r.restaurants) {
    assert.ok(x.rating >= 4 && x.is_open && x.city === 'Bengaluru')
    for (const d of x.matching_dishes) {
      const real = dishes.find(y => y.id === d.dish_id)
      assert.ok(real.price <= 300 && real.spice_level >= 3 && real.veg_type === 'veg' && real.prep_minutes + x.travel_minutes === d.eta_minutes && d.eta_minutes <= 40)
    }
  }
  assert.deepEqual((await call('search_restaurants', { query: 'Dosa Junction 7' })).restaurants.map((x: any) => x.restaurant_id), ['R007'])
  // Sample intent 6 asks for "Spice House 7", which is not in the dataset; a closed restaurant is explained too
  const wrongName = await call('search_restaurants', { query: 'Spice House 7' })
  assert.equal(wrongName.total_found, 0)
  assert.equal(wrongName.similar_names[0].restaurant_id, 'R007')
  assert.deepEqual((await call('search_restaurants', { query: 'Spice Junction 13' })).similar_names[0], { restaurant_id: 'R013', name: 'Spice Junction 13', is_open: false })
  assert.equal((await call('search_restaurants', { query: 'sushi' })).total_found, 0)
  assert.equal((await call('search_restaurants', { query: 'spicy sushi' })).total_found, 0)
  // Words that describe rather than name food do not hide everything
  const total = async (query?: string) => (await call('search_restaurants', { query })).total_found
  for (const q of ['Jain food', 'gluten free dinner', 'something nice']) assert.equal(await total(q), await total(), q)
  assert.equal(await total('street food'), (await call('search_restaurants', { cuisine: 'Street Food' })).total_found)
  const spicy = await call('search_restaurants', { query: 'something spicy' })
  assert.ok(spicy.total_found > 0 && spicy.restaurants.every((x: any) => x.matching_dishes.every((d: any) => d.spice_level >= 3)))
  // A restaurant called "Biryani something" must not make its other dishes count as biryani
  for (const city of ['Delhi', 'Mumbai', 'Pune']) {
    const there = await s.shopper({ diet: 'nonveg', city })
    for (const x of (await there.call('search_restaurants', { query: 'chicken biryani', limit: 20 })).restaurants)
      for (const d of x.matching_dishes) assert.match(d.name, /Biryani/)
  }
})

test('the demo logins in the README work, and a restart puts their profile back', async () => {
  const auth = new Auth(s.db), [demo] = DEMO.logins
  await auth.seedDemo()
  const logIn = async () => (await s.post('/api/auth/login', { email: demo!.email, password: DEMO.password })).json() as any
  await auth.updateProfile((await logIn()).user, { allergens: [], budget: 9000 })
  await auth.seedDemo()
  const { user } = await logIn()
  assert.deepEqual([user.diet, user.allergens, user.budget], ['veg', ['peanut'], 500])
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  for (const l of DEMO.logins) assert.ok(readme.includes(l.email) && readme.includes(DEMO.password))
})
