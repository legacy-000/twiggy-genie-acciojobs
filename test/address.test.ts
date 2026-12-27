import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { findSpot } from '../src/places.ts'
import { meansHere } from '../web/src/place.ts'
import { beforeYes } from '../web/src/spoken.ts'
import { startServer, type Server } from './helpers.ts'

// The AI follows a script, and the map service is a stand-in: these tests never leave this computer
type Step = string | [name: string, input?: object][]
let script: Step[] = [], n = 0, prompt = ''
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const model = new MockLanguageModelV4({ doStream: async options => {
  prompt = JSON.stringify(options.prompt)
  const step = script.shift() ?? 'Done.'
  const body: any[] = typeof step === 'string' ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step }, { type: 'text-end', id: 't' }]
    : step.map(([toolName, input], i) => ({ type: 'tool-call', toolCallId: `c${n++}_${i}`, toolName, input: JSON.stringify(input ?? {}) }))
  return { stream: simulateReadableStream({ chunks: [...body, { type: 'finish', usage, finishReason: { unified: typeof step === 'string' ? 'stop' : 'tool-calls', raw: undefined } }] as any[], initialDelayInMs: null, chunkDelayInMs: null }) }
} })
const real = globalThis.fetch, asked: string[] = []
let hits: object[] = [{ lat: '12.9352', lon: '77.6245' }]
globalThis.fetch = (async (u: any, o: any) => {
  if (!String(u).startsWith('https://nominatim')) return real(u, o)
  asked.push(new URL(String(u)).searchParams.get('q')!)
  return Response.json(hits)
}) as typeof fetch

let s: Server
before(async () => { s = await startServer(model) })
after(async () => { globalThis.fetch = real; await s.stop() })
async function person() {
  const res = await s.post('/api/auth/signup', { email: `d${n++}@example.com`, password: 'a long password', diet: 'veg', city: 'Bengaluru', address: '12 Test Road, Indiranagar' })
  const headers = { cookie: res.headers.get('set-cookie')!.split(';')[0]! }
  const get = async (path: string) => (await fetch(s.url + path, { headers })).json() as any
  const say = async (message: string, steps: Step[], here?: object) => {
    script = [...steps]
    const r = await s.post('/api/chat', { message, here }, headers)
    if (!r.ok) return [r.status]
    return (await r.text()).trim().split('\n').map(l => JSON.parse(l)).filter(e => e.type === 'tool_result').map(e => e.data)
  }
  return { headers, get, say, where: async () => (await get('/api/me')).user }
}
const order: Step[] = [[['add_to_cart', { dish_id: 'D2114' }], ['preview_order']], 'Shall I place it?']
const move = (input: object): Step[] => [[['set_delivery_address', input]], 'ok']

test('a spoken address is used, and the order goes there only after a new yes', async () => {
  const p = await person()
  await p.say('one mysore dosa', order)
  const [moved, tried] = await p.say('send it to flat 3 forum lane koramangala', [[['set_delivery_address', { address: 'Flat 3, Forum Lane, Koramangala' }]], [['place_order']], 'ok'])
  assert.equal(moved.delivery_address, 'Flat 3, Forum Lane, Koramangala')
  assert.equal(tried.error.code, 'no_preview', 'the old preview is gone')
  assert.equal((await p.where()).lat, 12.9352)
  const [again] = await p.say('ok show me', [[['preview_order']], 'Shall I?'])
  assert.equal(again.delivery_address, 'Flat 3, Forum Lane, Koramangala')
  const [done] = await p.say('yes', [[['place_order']], 'Placed.'])
  assert.equal(done.order.delivery_address, 'Flat 3, Forum Lane, Koramangala')
})

test('a yes in the same message as a new address orders nothing', async () => {
  const p = await person()
  await p.say('one mysore dosa', order)
  const r = await p.say('yes', [[['set_delivery_address', { saved: 'Home' }], ['place_order']], 'x'])
  assert.deepEqual(r.map((x: any) => x.error.code), ['not_saved', 'no_preview'])
})

test('saved addresses work by name, and the old address stays within reach', async () => {
  const p = await person()
  await s.post('/api/me/places', { label: 'Home', city: 'Bengaluru', address: '7 Lake View, HSR Layout', lat: 12.91, lng: 77.64 }, p.headers)
  assert.equal((await p.say('deliver to home', move({ saved: 'home' })))[0].delivery_address, '7 Lake View, HSR Layout')
  assert.match(prompt, /Home/)
  assert.deepEqual([(await p.where()).lat, (await p.get('/api/me/places')).places.map((x: any) => x.label)], [12.91, ['Home', 'Previous address']])
  await p.say('actually the old one', move({ saved: 'Previous address' }))
  assert.equal((await p.where()).address, '12 Test Road, Indiranagar')
  await p.say('deliver to 9 park street jayanagar and save it as work', move({ address: '9 Park Street, Jayanagar', save_as: 'Work' }))
  assert.ok((await p.get('/api/me/places')).places.some((x: any) => x.label === 'Work' && x.address === '9 Park Street, Jayanagar'))
})

test('the AI cannot make up an address, a location or a city', async () => {
  const p = await person(), code = async (...a: Parameters<typeof p.say>) => (await p.say(...a))[0].error.code
  assert.equal(await code('send it to my office', move({ address: '22 Residency Road, Shanthala Nagar' })), 'not_said')
  assert.equal(await code('deliver to where i am', move({ current_location: true })), 'no_location')
  assert.equal(await code('deliver somewhere else', move({})), 'address_needed')
  assert.equal(await code('to 4 beach road goa', move({ address: '4 Beach Road', city: 'Goa' })), 'unknown_city')
  await p.say('one mysore dosa', order)
  assert.equal(await code('send it to 4 hill road mumbai', move({ address: '4 Hill Road', city: 'Mumbai' })), 'other_city')
  assert.equal((await p.where()).address, '12 Test Road, Indiranagar')
})

test('the current location is used only when the browser sent it, and must be real', async () => {
  const p = await person(), here = { city: 'Bengaluru', address: 'Hosur Road, Lakkasandra', lat: 12.9345, lng: 77.6112 }
  assert.equal((await p.say('to my current location', move({ current_location: true }), here))[0].delivery_address, here.address)
  assert.equal((await p.where()).lng, 77.6112)
  assert.deepEqual(await p.say('to my current location', [], { ...here, city: 'Pune' }), [400])
  for (const yes of ['deliver to my current location', 'send it to where I am', 'meri location par bhejo', 'yahan bhej do', 'मेरी लोकेशन पर भेजो']) assert.ok(meansHere(yes), yes)
  for (const no of ['where is my rider', 'deliver to home', 'yes', 'spicy food near me']) assert.ok(!meansHere(no), no)
})

test('finding the spot copes with house numbers, wrong places and no answer', async () => {
  asked.length = 0; hits = []
  assert.equal(await findSpot('Flat 3, Forum Lane', 'Bengaluru'), undefined)
  assert.deepEqual(asked, ['Flat 3, Forum Lane, Bengaluru', 'Forum Lane, Bengaluru'])
  hits = [{ lat: '48.85', lon: '2.35' }]
  assert.equal(await findSpot('Forum Lane', 'Bengaluru'), undefined, 'Paris is not in Bengaluru')
  assert.equal(await findSpot('x', 'Bengaluru', (async () => { throw new Error('down') }) as typeof fetch), undefined)
})

test('the address is spoken before a yes when Genie left it out', () => {
  assert.match(beforeYes('₹272. Shall I?', 272, [], false, 'Flat 3, Forum Lane'), /It goes to Flat 3, Forum Lane/)
  assert.equal(beforeYes('₹272 to flat 3, forum lane. Shall I?', 272, [], false, 'Flat 3, Forum Lane'), '')
})
