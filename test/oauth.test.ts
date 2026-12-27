import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startServer, type Server } from './helpers.ts'

let s: Server
before(async () => { s = await startServer() })
after(() => s.stop())

/** The official MCP client, as an assistant would use it. */
function assistant() {
  const kept: any = {}
  const provider: OAuthClientProvider = {
    redirectUrl: 'https://assistant.example/callback', state: () => 'abc',
    clientMetadata: { client_name: 'Test Assistant', redirect_uris: ['https://assistant.example/callback'], token_endpoint_auth_method: 'none' },
    clientInformation: () => kept.client, saveClientInformation: c => { kept.client = c }, tokens: () => kept.tokens, saveTokens: t => { kept.tokens = t },
    redirectToAuthorization: u => { kept.go = u }, saveCodeVerifier: v => { kept.verifier = v }, codeVerifier: () => kept.verifier,
  }
  return { kept, provider }
}
async function login(email: string) {
  const r = await s.post('/api/auth/signup', { email, password: 'long enough', diet: 'veg', allergens: ['peanut'], city: 'Pune', address: '12 MG Road' })
  return { cookie: r.headers.get('set-cookie')!.split(';')[0]! }
}
async function ask(provider: OAuthClientProvider, kept: any) {
  assert.equal(await auth(provider, { serverUrl: `${s.url}/mcp` }), 'REDIRECT')
  const to = (await fetch(kept.go, { redirect: 'manual' })).headers.get('location')!
  assert.ok(to.startsWith(`${s.url}/?connect=`))
  return `/api/oauth/${new URL(to).searchParams.get('connect')}`
}

test('an assistant connects by login, with the official client, and only after a yes', async () => {
  const { kept, provider } = assistant(), path = await ask(provider, kept), me = await login('o1@example.com')
  assert.equal((await fetch(s.url + path)).status, 401)
  assert.deepEqual(await (await fetch(s.url + path, { headers: me })).json(), { name: 'Test Assistant', goes_to: 'assistant.example' })
  const { redirect } = await (await s.post(path, { allow: true }, me)).json() as any, back = new URL(redirect)
  assert.deepEqual([back.origin, back.searchParams.get('state')], ['https://assistant.example', 'abc'])
  const code = back.searchParams.get('code')!
  assert.equal((await s.post(path, { allow: true }, me)).status, 404) // answered once

  assert.equal(await auth(provider, { serverUrl: `${s.url}/mcp`, authorizationCode: code }), 'AUTHORIZED')
  const client = new Client({ name: 'assistant', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`), { authProvider: provider }) as any)
  const found: any = await client.callTool({ name: 'search_restaurants', arguments: {} })
  assert.deepEqual([found.structuredContent.profile_applied.city, found.structuredContent.profile_applied.allergens], ['Pune', ['peanut']])
  await client.close()
  await assert.rejects(async () => auth(provider, { serverUrl: `${s.url}/mcp`, authorizationCode: code })) // a code works once
  // The new token is an assistant's token: it cannot change the profile
  assert.equal((await fetch(`${s.url}/api/me`, { method: 'PATCH', headers: { Authorization: `Bearer ${kept.tokens.access_token}`, 'content-type': 'application/json' }, body: '{"allergens":[]}' })).status, 401)
})

test('no, a wrong verifier, or an unknown return address gives no access', async () => {
  const { kept, provider } = assistant(), me = await login('o2@example.com')
  const no = await (await s.post(await ask(provider, kept), { allow: false }, me)).json() as any
  assert.deepEqual([new URL(no.redirect).searchParams.get('error'), new URL(no.redirect).searchParams.get('code')], ['access_denied', null])

  const yes = await (await s.post(await ask(provider, kept), { allow: true }, me)).json() as any
  kept.verifier = 'x'.repeat(50)
  await assert.rejects(async () => auth(provider, { serverUrl: `${s.url}/mcp`, authorizationCode: new URL(yes.redirect).searchParams.get('code')! }))

  const other = new URL(kept.go)
  other.searchParams.set('redirect_uri', 'https://evil.example/')
  assert.equal((await fetch(other, { redirect: 'manual' })).status, 400)
})
