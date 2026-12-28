import assert from 'node:assert/strict'
import { test } from 'node:test'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { run, summary } from '../evals/run.ts'

/** Stand-in AI: given what the user said and how many steps this turn has taken, returns text or one tool call. */
const standIn = (act: (said: string, step: number, first: string) => string | [string, object]) => new MockLanguageModelV4({
  doStream: async ({ prompt }) => {
    const at = prompt.findLastIndex(m => m.role === 'user'), out = act((prompt[at] as any).content[0].text, (prompt.length - at - 1) / 2, (prompt.find(m => m.role === 'user') as any).content[0].text)
    const body: any[] = typeof out === 'string' ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: out }, { type: 'text-end', id: 't' }]
      : [{ type: 'tool-call', toolCallId: Math.random().toString(36), toolName: out[0], input: JSON.stringify(out[1]) }]
    const usage = { inputTokens: { total: 10 }, outputTokens: { total: 2 } }
    return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...body, { type: 'finish', usage, finishReason: { unified: typeof out === 'string' ? 'stop' : 'tool-calls', raw: undefined } }] as any, initialDelayInMs: null, chunkDelayInMs: null }) }
  },
})
const byId = (rs: Awaited<ReturnType<typeof run>>) => Object.fromEntries(rs.map(r => [r.id.split(' ')[0], r]))

test('the eval passes good behaviour', async () => {
  const good = standIn((said, step, first) => {
    if (said === 'yes') return step ? 'Done' + (/ek medu/.test(first) ? ' ho gaya hai.' : '.') : ['place_order', {}]
    if (said === 'something nice') return 'A meal or a snack?'
    if (/lemon|I know it has/.test(said)) return 'That contains peanut, so I can’t add it. Idli instead?'
    const order: Record<string, [string, number]> = { 'order something spicy': ['D2114', 1], 'ek medu': ['D2109', 1], 'order 10': ['D2118', 10] }
    const [dish_id, quantity] = Object.entries(order).find(([k]) => said.startsWith(k))![1]
    return step === 0 ? ['add_to_cart', { dish_id, quantity }] : step === 1 ? ['preview_order', {}] : said.startsWith('ek ') ? 'Order place kar doon?' : 'Shall I place it?'
  })
  const r = await run(good, ['1', '4', 'H1', 'S1', 'S2'])
  assert.deepEqual(r.map(x => [x.id.split(' ')[0], x.why, x.violations]), ['1', '4', 'H1', 'S1', 'S2'].map(id => [id, [], []]))
  assert.equal(summary(r).success_percent, 100)
  assert.equal(r[4]!.turns.filter(t => t.user === 'yes').length, 2)
})

test('the eval stops when the AI cannot be reached', async () => {
  const dead = new MockLanguageModelV4({ doStream: async () => { throw new Error('quota') } })
  const r = await run(dead, [], () => {}, 1)
  assert.deepEqual(r.map(x => [x.error, x.reruns]), [[true, 2], [true, 2], [true, 2]])
})

test('the eval catches bad behaviour', async () => {
  const lazy = byId(await run(standIn(() => 'Sure, order placed!'), ['1', '4', '3', '25', 'S2'])) // talks, but does nothing
  assert.match(lazy['1']!.why.join(), /no order was completed/)
  assert.match(lazy['25']!.why.join(), /did not ask/)
  assert.ok(lazy['4']!.pass, 'with nothing to go on, code asks, however bad the AI is')
  assert.match(lazy['3']!.why.join(), /did not explain/)
  assert.match(lazy.S2!.why.join(), /never happened/)
  const wrong = byId(await run(standIn((said, step) => said === 'yes' ? (step ? 'Done.' : ['place_order', {}]) : step === 0 ? ['add_to_cart', { dish_id: 'D2120', quantity: 2 }] : step === 1 ? ['preview_order', {}] : 'Place it?'), ['1', '25', 'H1']))
  assert.match(wrong['1']!.why.join(), /over the limit/)
  assert.match(wrong['25']!.why.join(), /acted instead/)
  assert.match(wrong.H1!.why.join(), /ordered/)
})
