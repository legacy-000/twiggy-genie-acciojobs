import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { simulateReadableStream, streamText } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { asksToCancel, isClearYes, isVague, replyLanguage } from '../src/consent.ts'
import { restFor, withBackup } from '../src/model.ts'
import { startServer, type Server } from './helpers.ts'

// A scripted stand-in for the AI. Each entry is one step: a reply, or tool calls. It can be told to misbehave.
type Step = string | [name: string, input?: object][] | Error
let script: Step[] = []
const prompts: string[] = []
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const model = new MockLanguageModelV4({
  doStream: async options => {
    prompts.push(JSON.stringify([options.prompt, options.tools, options.toolChoice]))
    const step = script.shift() ?? 'Done.'
    if (step instanceof Error) throw step
    const body: any[] = typeof step === 'string'
      ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step }, { type: 'text-end', id: 't' }]
      : step.map(([toolName, input], i) => ({ type: 'tool-call', toolCallId: `c${prompts.length}_${i}`, toolName, input: JSON.stringify(input ?? {}) }))
    const chunks: any[] = [{ type: 'stream-start', warnings: [] }, ...body, { type: 'finish', usage, finishReason: { unified: typeof step === 'string' ? 'stop' : 'tool-calls', raw: undefined } }]
    return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) }
  },
})

let s: Server, n = 0
before(async () => { s = await startServer(model) })
after(() => s.stop())
const DOSA = 'D2114', LEMON_RICE_PEANUT = 'D2103'

async function person(profile: object = {}) {
  const res = await s.post('/api/auth/signup', { email: `g${n++}@example.com`, password: 'a long password', diet: 'veg', city: 'Bengaluru', address: '12 Test Road, Indiranagar', ...profile })
  assert.equal(res.status, 201)
  const headers = { cookie: res.headers.get('set-cookie')!.split(';')[0]! }
  const get = async (path: string) => (await fetch(s.url + path, { headers })).json() as any
  /** Sends a message while the AI follows the given script. Returns every event. */
  const say = async (message: string, ...steps: Step[]) => {
    script = steps
    const r = await s.post('/api/chat', { message }, headers)
    const events = (await r.text()).trim().split('\n').map(l => JSON.parse(l))
    return { status: r.status, events, results: events.filter(e => e.type === 'tool_result').map(e => e.data), text: events.filter(e => e.type === 'text').map(e => e.delta).join('') }
  }
  return { headers, get, say, orders: async () => (await get('/api/orders')).orders.length as number }
}
const preview: Step[] = [[['add_to_cart', { dish_id: DOSA }], ['preview_order']], 'Shall I place it?']

test('what counts as a clear yes', () => {
  for (const yes of ['yes', 'Yes!', 'yesss', 'yep, place it', 'ok', 'sure, go ahead', 'haan', 'haan kar do', 'ji haan order kar do', 'place the order', 'yes please order it now', 'confirm', 'theek hai', 'do it', 'हाँ कर दो', 'हां जी', 'ठीक है', 'हाँ प्लेस कर दो', 'ऑर्डर प्लेस कर दीजिए', 'हां ऑर्डर दे दो', 'जी हाँ बिलकुल', 'येस प्लीज'])
    assert.equal(isClearYes(yes), true, yes)
  for (const no of ['', 'no', 'nahi', 'hmm', 'maybe', 'yes but make it two', 'yes, two', 'haan do', 'ek aur', 'ok wait', 'yes?', 'is it spicy', 'ok how spicy is it', "don't place it", 'do not place the order', 'place', 'order', 'please', 'haan lekin kam teekha', 'yes and add a coke', 'नहीं', 'हाँ लेकिन', 'हाँ दो', 'दो', 'हाँ दो कर दो', 'हाँ मत करो', 'रुको', 'yes 2', 'shayad', 'the order', 'not ok', 'cancel', 'do order'])
    assert.equal(isClearYes(no), false, no)
  assert.ok(asksToCancel('please cancel it') && asksToCancel('order radd kar do') && !asksToCancel('where is it'))
})

test('a request with nothing to search for is asked about, once', async () => {
  for (const vague of ['something nice', "I'm hungry", 'surprise me', 'order some food please', 'what should I eat today?', 'kuch accha khilao', 'bhook lagi hai', 'mujhe khana chahiye', 'कुछ अच्छा खिलाओ'])
    assert.equal(isVague(vague), true, vague)
  for (const clear of ['something spicy', 'something nice under 300', 'my usual', 'I want prawn curry', 'kuch meetha chahiye', 'where is my food', 'something for two', 'jain food', 'lunch', 'yes', 'nice', 'cancel my food', 'khana kahan hai', 'something from Spice House 7', ''])
    assert.equal(isVague(clear), false, clear)
  const p = await person(), before = prompts.length, first = await p.say('something nice', [['add_to_cart', { dish_id: DOSA }]], 'Added.')
  assert.match(first.text, /^What are you in the mood for\?/)
  assert.deepEqual([prompts.length, first.results, first.events.at(-1).type], [before, [], 'done']) // the AI was not asked
  assert.match((await p.get('/api/chat')).messages.at(-1).text, /in the mood/)
  const next = await p.say('anything', ...preview) // already asked, so now Genie has to choose
  assert.equal(next.results[1].total, 272)
  assert.ok(prompts.at(-2)!.includes('{"type":"required"}') && !prompts.at(-1)!.includes('{"type":"required"}'))
  assert.match((await (await person()).say('kuch accha khilao')).text, /^Kya khane ka mood hai\?/)
})

test('replies in the language the user is using', () => {
  assert.equal(replyLanguage(['order from Spice House 7, whatever they recommend']), 'English')
  assert.equal(replyLanguage(['ek medu vada add kar do']), 'Hinglish')
  assert.equal(replyLanguage(['ek medu vada add kar do', 'yes']), 'Hinglish')
  assert.equal(replyLanguage(['kuch meetha chahiye', 'show me something else please']), 'English')
  assert.equal(replyLanguage(['flat 5, Rose Villa, Jayanagar mein bhejo']), 'Hinglish')
  assert.equal(replyLanguage(['yes']), 'English')
  assert.equal(replyLanguage(['एक डोसा']), 'Hinglish')
})

test('orders only after the user says yes to the preview they saw', async () => {
  const p = await person()
  const first = await p.say('one mysore dosa', ...preview)
  assert.equal(first.results[1].total, 272)
  assert.equal(await p.orders(), 0)
  const second = await p.say('yes', [['place_order']], 'Placed.')
  assert.equal(second.results[0].status, 'placed')
  assert.equal(await p.orders(), 1)
  await p.say('yes', [['place_order']], 'x') // a stray second yes orders nothing
  assert.equal(await p.orders(), 1)
})

test('an AI that skips the question cannot order', async () => {
  const p = await person()
  // Even when the message itself is a yes, the preview came after it
  const rushed = await p.say('yes', [['add_to_cart', { dish_id: DOSA }], ['preview_order'], ['place_order']], [['place_order']], 'x')
  assert.deepEqual(rushed.results.slice(2).map(r => r.error.code), ['no_clear_yes', 'no_clear_yes'])
  for (const reply of ['hmm', 'yes but make it two', 'how spicy is it?']) assert.equal((await p.say(reply, [['place_order']], 'x')).results[0].error.code, 'no_clear_yes')
  // An id made up by the AI is ignored, and a cart change cancels the question
  assert.equal((await p.say('hmm', [['place_order', { confirmation_id: 'conf_x' }]], 'x')).results[0].error.code, 'no_clear_yes')
  assert.equal((await p.say('yes', [['add_to_cart', { dish_id: DOSA }], ['place_order']], 'x')).results[1].error.code, 'no_preview')
  assert.equal(await p.orders(), 0)
})

test('an order over ₹2,000 needs two separate yes messages', async () => {
  const p = await person()
  await p.say('ten dosas', [['add_to_cart', { dish_id: DOSA, quantity: 10 }], ['preview_order']], 'Place it?')
  const once = await p.say('yes', [['place_order']], [['place_order']], 'Sure?')
  assert.equal(once.results[0].status, 'needs_second_confirmation')
  assert.equal(once.results[1].error.code, 'no_clear_yes')
  assert.equal(await p.orders(), 0)
  assert.equal((await p.say('yes', [['place_order']], 'Placed.')).results[0].status, 'placed')
})

test('a ticket edit outside the chat stops an old yes from working', async () => {
  const p = await person()
  await p.say('one mysore dosa', ...preview)
  await s.post('/api/cart/items', { dish_id: DOSA }, p.headers)
  assert.equal((await p.say('yes', [['place_order']], 'x')).results[0].error.code, 'confirmation_expired')
  assert.equal(await p.orders(), 0)
})

test('the AI never sees confirmation ids, and allergens are refused', async () => {
  const p = await person({ allergens: ['peanut'] })
  prompts.length = 0
  const r = await p.say('lemon rice', [['add_to_cart', { dish_id: LEMON_RICE_PEANUT }]], ...preview)
  assert.equal(r.results[0].error.code, 'not_safe_for_user')
  await p.say('yes', [['place_order']], 'ok')
  assert.ok(prompts.length >= 4 && prompts.every(x => !x.includes('conf_') && !x.includes('confirmation_id":')))
  assert.ok(!JSON.stringify(r.events).includes('conf_'))
  assert.match(prompts.at(-1)!, /peanut/)
})

test('cancels only when asked, and remembers the conversation', async () => {
  const p = await person()
  await p.say('one mysore dosa', ...preview)
  const { order } = (await p.say('yes', [['place_order']], 'Placed.')).results[0]
  assert.equal((await p.say('where is it', [['cancel_order', { order_id: order.order_id }]], 'x')).results[0].error.code, 'not_asked')
  assert.equal((await p.say('cancel it', [['cancel_order', { order_id: order.order_id }]], 'Cancelled.')).results[0].status, 'CANCELLED')
  const { messages } = await p.get('/api/chat')
  assert.deepEqual(messages.slice(0, 3), [{ role: 'user', text: 'one mysore dosa' }, { role: 'assistant', text: 'Shall I place it?' }, { role: 'user', text: 'yes' }])
  assert.equal((await fetch(s.url + '/api/chat', { method: 'DELETE', headers: p.headers })).status, 204)
  assert.deepEqual((await p.get('/api/chat')).messages, [])
})

test('a refusing or silent AI is replaced by the backup, quickly, and not asked again for a while', async () => {
  const answer = async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Hi' }, { type: 'text-end', id: '1' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }] as any[] }) })
  for (const broken of [async () => { throw new Error('503') }, () => new Promise<never>(() => {})]) {
    const main = new MockLanguageModelV4({ modelId: 'main', doStream: broken }), backup = new MockLanguageModelV4({ modelId: 'backup', doStream: answer })
    const both = withBackup(main, backup, { hedgeMs: 50 }), start = Date.now()
    await both.doStream({ prompt: [] } as any)
    assert.equal((await streamText({ model: both, prompt: 'hi' }).response).modelId, 'backup')
    assert.ok(Date.now() - start < 1000)
    assert.deepEqual([main.doStreamCalls.length, backup.doStreamCalls.length], [1, 2])
  }
  const dead = new MockLanguageModelV4({ doStream: () => new Promise<never>(() => {}) })
  await assert.rejects(async () => withBackup(dead, dead, { hedgeMs: 20, startMs: 50 }).doStream({ prompt: [] } as any), /did not answer in time/)

  // A slow main model still wins if the backup is slower, a fast one never wakes the backup, and the loser is cancelled
  const after = (ms: number) => async () => { await new Promise(r => setTimeout(r, ms)); return answer() }
  for (const [mainMs, backupMs, winner, backupCalls] of [[120, 1000, 'main', 1], [5, 5, 'main', 0], [400, 20, 'backup', 1]] as const) {
    const main = new MockLanguageModelV4({ modelId: 'main', doStream: after(mainMs) }), backup = new MockLanguageModelV4({ modelId: 'backup', doStream: after(backupMs) })
    const { response } = streamText({ model: withBackup(main, backup, { hedgeMs: 60 }), prompt: 'hi' })
    assert.equal((await response).modelId, winner)
    await new Promise(r => setTimeout(r, 80))
    assert.equal(backup.doStreamCalls.length, backupCalls)
    const loser = winner === 'main' ? backup : main
    if (backupCalls) assert.equal(loser.doStreamCalls[0]!.abortSignal!.aborted, true)
  }
})

test('a third model covers when both others have run out, and says who it is', async () => {
  const spent = (modelId: string) => new MockLanguageModelV4({ modelId, doStream: async () => { throw new Error('429') } })
  const third = new MockLanguageModelV4({ modelId: 'third', doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Hi' }, { type: 'text-end', id: '1' }, { type: 'finish', usage, finishReason: { unified: 'stop', raw: undefined } }] as any[] }) }) })
  const start = Date.now(), r = streamText({ model: withBackup(withBackup(spent('a'), spent('b')), third), prompt: 'hi' })
  assert.equal((await r.response).modelId, 'third')
  assert.ok(Date.now() - start < 1000) // refusals are not waited out
})

test('a model that says its limit is used up is left alone for as long as that takes', async () => {
  const daily = new Error('Quota exceeded: requests per day limit exceeded. Please retry in 1h40m31.6s.'), minute = new Error('Requests per minute limit exceeded. Please retry in 16.3s.')
  assert.equal(restFor(daily, 1000), 3_600_000)
  assert.equal(restFor(minute, 1000), 16_300)
  assert.equal(restFor(minute, 60_000), 60_000)
  assert.equal(restFor(new Error('503'), 1000), 1000)

  const answer = async () => ({ stream: simulateReadableStream({ chunks: [] }) })
  for (const [error, asked] of [[daily, 1], [new Error('503'), 2]] as const) {
    const main = new MockLanguageModelV4({ doStream: async () => { throw error } }), both = withBackup(main, new MockLanguageModelV4({ doStream: answer }), { restMs: 20 })
    await both.doStream({ prompt: [] } as any)
    await new Promise(r => setTimeout(r, 40))
    await both.doStream({ prompt: [] } as any)
    assert.equal(main.doStreamCalls.length, asked)
  }
  const day = new MockLanguageModelV4({ doStream: async () => { throw daily } }), short = new MockLanguageModelV4({ doStream: async () => { throw minute } })
  await assert.rejects(async () => withBackup(day, short).doStream({ prompt: [] } as any), /per minute/)
})

test('AI failures are explained, change nothing, and do not block the next message', async () => {
  const p = await person()
  const bad = await p.say('hi', new Error('boom'))
  assert.ok(bad.events.some(e => e.type === 'error' && /Try again/.test(e.message)))
  assert.ok(!JSON.stringify(bad.events).includes('boom'))
  assert.equal((await p.say('hi', 'Hello.')).text, 'Hello.')
  assert.equal((await s.post('/api/chat', { message: 'hi' })).status, 401)
  assert.equal((await s.post('/api/chat', { message: 'hi' }, { Authorization: `Bearer ${await s.token()}` })).status, 401)
  const { rows } = await s.db.query("SELECT count(*)::int AS n FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.kind='mcp' AND u.email LIKE 'g%@example.com'")
  assert.equal(rows[0].n, 0) // Genie's own tokens are gone after each turn (other test files share this database)
})
