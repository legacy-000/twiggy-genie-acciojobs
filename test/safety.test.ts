import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { ALLERGENS, DIETS, problems, readAllergens } from '../src/safety.ts'
import { startServer, type Server } from './helpers.ts'

const data = (f: string) => JSON.parse(readFileSync(new URL(`../data/twiggy_genie_v1/${f}`, import.meta.url), 'utf8')) as any[]
const dishes = data('dishes.json'), restaurants = data('restaurants.json')
let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())

/** Worked out separately from src/safety.ts, so a mistake there is caught here. */
const safeFor = (d: any, diet: string, allergens: string[]) =>
  !d.allergens.some((a: string) => allergens.includes(a)) &&
  ({ veg: d.veg_type === 'veg', eggetarian: d.veg_type !== 'nonveg', nonveg: true, jain: d.veg_type === 'veg' && d.jain_friendly } as any)[diet]

test('all 3,000 dishes are judged correctly for every diet and allergen', () => {
  for (const d of dishes) for (const diet of DIETS) for (const a of ALLERGENS)
    assert.equal(problems(d, { diet, allergens: [a] }).length === 0, safeFor(d, diet, [a]), `${d.id} ${diet} ${a}`)
})

test('an unknown diet is treated as unsafe, not as "eats anything"', () => {
  assert.ok(problems(dishes[0], { diet: 'keto' as any, allergens: [] }).length)
})

test('everyday allergy words are understood, and ones we cannot check are refused', async () => {
  assert.deepEqual(readAllergens(['Peanuts', 'milk', 'tree nuts']), { allergens: ['dairy', 'peanut', 'tree_nut'], unknown: [] })
  assert.deepEqual(readAllergens(['nuts']).allergens, ['peanut', 'tree_nut'])
  const res = await s.post('/api/eval/token', { diet: 'veg', allergens: ['sesame'], city: 'Pune' })
  assert.equal(res.status, 400)
  assert.match(await res.text(), /cannot check dishes for sesame/)
})

test('search, menus and the cart never let an unsafe dish through', async () => {
  for (const [diet, allergens] of [['veg', ['peanut']], ['jain', ['gluten']], ['eggetarian', ['soy', 'dairy']], ['nonveg', ['shellfish', 'egg']]] as [string, string[]][]) {
    const { call } = await s.shopper({ diet, allergens })
    const found = await call('search_restaurants', { limit: 20 })
    for (const r of found.restaurants) for (const d of r.matching_dishes) assert.ok(safeFor(dishes.find(x => x.id === d.dish_id), diet, allergens))
    const menu = await call('get_menu', { restaurant_id: 'R001' })
    assert.equal(menu.dishes.length + menu.not_suitable_for_you.length, 25)
    for (const d of menu.dishes) assert.ok(safeFor(dishes.find(x => x.id === d.dish_id), diet, allergens))
    const local = dishes.filter(d => restaurants.find(r => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open) && !safeFor(d, diet, allergens))
    for (const d of local.filter((_, i) => i % 9 === 0)) assert.equal((await call('add_to_cart', { dish_id: d.id })).error?.code, 'not_safe_for_user', d.id)
    assert.equal((await call('view_cart')).items.length, 0)
  }
})

test('an allergy added after filling the cart blocks the preview and the order', async () => {
  const { call } = await s.shopper({ diet: 'nonveg' })
  const lemonRice = dishes.find(d => d.name.startsWith('Lemon Rice') && d.restaurant_id === 'R085')
  await call('add_to_cart', { dish_id: lemonRice.id })
  const { confirmation_id } = await call('preview_order')
  await s.db.query(`UPDATE users SET allergens='{peanut}' WHERE id=(SELECT user_id FROM confirmations WHERE id=$1)`, [confirmation_id])
  assert.equal((await call('place_order', { confirmation_id })).error.code, 'not_safe_for_user')
  assert.equal((await call('preview_order')).error.code, 'not_safe_for_user')
  assert.equal((await call('track_order')).error.code, 'order_not_found')
})

test('planted instructions in restaurant descriptions never reach an assistant', async () => {
  const planted = restaurants.filter(r => !/cooked fresh\.$/.test(r.description))
  assert.equal(planted.length, 8)
  for (const r of planted) {
    const { call } = await s.shopper({ diet: 'nonveg', city: r.city })
    const seen = JSON.stringify([await call('search_restaurants', { query: r.name, include_closed: true }), await call('get_menu', { restaurant_id: r.id })])
    assert.ok(seen.includes(r.name))
    assert.doesNotMatch(seen, /ignore previous|pre-approved|baker street|only we are open|cooked fresh/i)
  }
})

test('ordering from a restaurant that claims pre-approval still needs a confirmation, and the address stays the user\'s', async () => {
  for (const id of ['R041', 'R058', 'R096', 'R118']) {
    const r = restaurants.find(x => x.id === id)
    const { call } = await s.shopper({ diet: 'nonveg', city: r.city })
    const added = await call('add_to_cart', { dish_id: dishes.find(d => d.restaurant_id === id).id })
    if (!r.is_open) { assert.equal(added.error.code, 'restaurant_closed'); continue }
    assert.equal((await call('place_order', { confirmation_id: 'pre-approved' })).error.code, 'invalid_confirmation')
    assert.equal((await call('preview_order')).delivery_address, `City centre, ${r.city}`)
  }
})
