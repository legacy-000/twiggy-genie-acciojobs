import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer, type Server } from './helpers.ts'

let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())
const DOSA = 'D2114'

async function host(email: string, allergens: string[] = []) {
  const r = await s.post('/api/auth/signup', { email, password: 'long enough', name: 'Asha Rao', diet: 'nonveg', allergens, city: 'Bengaluru', address: '12 MG Road' })
  const headers = { cookie: r.headers.get('set-cookie')!.split(';')[0]! }
  await s.post('/api/cart/items', { dish_id: DOSA }, headers)
  const { group } = await (await s.post('/api/group', {}, headers)).json() as any
  return { headers, group, get: async (path: string) => (await fetch(s.url + path, { headers })).json() as any }
}
async function friend(code: string, who: object) {
  const { token } = await (await s.post(`/api/group/${code}/join`, { name: 'Ravi', diet: 'nonveg', allergens: [], ...who })).json() as any
  const headers = { Authorization: `Bearer ${token}` }
  return {
    menu: async () => (await fetch(`${s.url}/api/group/${code}/menu`, { headers })).json() as any,
    add: async (dish_id: string, quantity = 1) => { const r = await s.post(`/api/group/${code}/items`, { dish_id, quantity }, headers); return { status: r.status, body: await r.json() as any } },
  }
}
const dishes = () => s.commerce.catalog.menus.get('R085')!

test('friends add dishes to the host cart, and adding one voids the preview', async () => {
  const h = await host('h1@example.com')
  const preview = await (await s.post('/api/cart/preview', {}, h.headers)).json() as any
  const look = await (await fetch(`${s.url}/api/group/${h.group.code}`)).json() as any
  assert.deepEqual(look, { host: 'Asha', restaurant: 'Sweet Corner 85' }) // nothing private before joining
  const f = await friend(h.group.code, {})
  assert.equal((await f.add(DOSA, 2)).status, 200)
  assert.equal((await h.get('/api/cart')).items[0].quantity, 3)
  assert.deepEqual((await h.get('/api/group')).group.added.map((a: any) => [a.by, a.quantity]), [['Ravi', 2]])
  assert.equal((await s.post('/api/orders', { confirmation_id: preview.confirmation_id }, h.headers)).status, 400)
})

test('a dish must suit both the friend and the host', async () => {
  const has = (a: string) => dishes().find(d => d.allergens.includes(a))
  const a = ['dairy', 'gluten', 'peanut', 'tree_nut', 'soy'].filter(has), [mine, theirs] = [a[0]!, a[1]!]
  const h = await s.post('/api/auth/signup', { email: 'h2@example.com', password: 'long enough', diet: 'nonveg', allergens: [mine], city: 'Bengaluru', address: '12 MG Road' })
  const headers = { cookie: h.headers.get('set-cookie')!.split(';')[0]! }
  const safe = dishes().find(d => !d.allergens.includes(mine))!
  await s.post('/api/cart/items', { dish_id: safe.id }, headers)
  const { group } = await (await s.post('/api/group', {}, headers)).json() as any
  const f = await friend(group.code, { allergens: [theirs] })
  for (const d of (await f.menu()).dishes) assert.ok(![mine, theirs].some(x => s.commerce.catalog.dishes.get(d.dish_id)!.allergens.includes(x)), d.name)
  const own = await f.add(has(theirs)!.id)
  assert.equal(own.body.error.code, 'not_safe_for_user')
  const table = await f.add(dishes().find(d => d.allergens.includes(mine) && !d.allergens.includes(theirs))!.id)
  assert.equal(table.body.error.code, 'not_safe_for_table')
  assert.ok(!table.body.error.message.includes(mine)) // the host's allergy is not told to the friend
})

test('a friend cannot order, use another group, or add after the order is placed', async () => {
  const h = await host('h3@example.com'), other = await host('h4@example.com'), f = await friend(h.group.code, {})
  assert.equal((await s.post(`/api/group/${h.group.code}/items`, { dish_id: DOSA })).status, 401)
  const t = await (await s.post(`/api/group/${h.group.code}/join`, { name: 'Mia', diet: 'veg' })).json() as any, bearer = { Authorization: `Bearer ${t.token}` }
  assert.equal((await s.post('/api/cart/preview', {}, bearer)).status, 401)
  assert.equal((await s.post('/mcp', {}, bearer)).status, 401)
  assert.equal((await s.post(`/api/group/${other.group.code}/items`, { dish_id: DOSA }, bearer)).status, 401)
  assert.equal((await f.add('D0001')).status, 404) // another restaurant
  const { confirmation_id } = await (await s.post('/api/cart/preview', {}, h.headers)).json() as any
  assert.equal(((await (await s.post('/api/orders', { confirmation_id }, h.headers)).json()) as any).status, 'placed')
  assert.equal((await f.add(DOSA)).body.error.code, 'group_closed')
  assert.equal((await h.get('/api/cart')).items.length, 0)
})
