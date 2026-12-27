import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { generateKeyPair, SignJWT } from 'jose'
import { Google } from '../src/google.ts'
import { startServer, type Server } from './helpers.ts'

const [real, fake] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('RS256')])
let s: Server
before(async () => { s = await startServer(undefined, new Google('our-app', async () => real.publicKey)) })
after(() => s.stop())
const jwt = (claims: object = {}, o: { key?: CryptoKey; aud?: string; iss?: string; exp?: string } = {}) =>
  new SignJWT({ email: 'gita@example.com', email_verified: true, name: 'Gita', ...claims }).setProtectedHeader({ alg: 'RS256' }).setSubject((claims as any).sub ?? 'g1')
    .setIssuedAt().setExpirationTime(o.exp ?? '1h').setAudience(o.aud ?? 'our-app').setIssuer(o.iss ?? 'https://accounts.google.com').sign(o.key ?? real.privateKey)
const login = (credential: string, more = {}, path = '/api/auth/google') => s.post(path, { credential, ...more })
const profile = { diet: 'veg', allergens: ['peanut'], city: 'Pune', address: '12 MG Road' }

test('a Google login asks for the food profile once, then goes straight in', async () => {
  assert.deepEqual(await (await login(await jwt())).json(), { needs_profile: true, email: 'gita@example.com', name: 'Gita', replaces: false })
  const made = await login(await jwt(), { profile }), { user } = await made.json() as any
  assert.deepEqual([user.name, user.allergens, !!made.headers.get('set-cookie')], ['Gita', ['peanut'], true])
  assert.equal((await (await login(await jwt({ email: 'new@example.com' }))).json() as any).user.id, user.id) // the Google id counts, not the email
  assert.equal((await s.post('/api/auth/login', { email: 'gita@example.com', password: '' })).status, 401)
})

test('forged, expired and misdirected tokens are refused', async () => {
  const bad = [jwt({}, { key: fake.privateKey }), jwt({}, { aud: 'another-app' }), jwt({}, { iss: 'https://evil.example' }), jwt({}, { exp: '-1h' }), jwt({ email_verified: false }), Promise.resolve('a.b.c')]
  for (const t of bad) assert.equal((await login(await t, { profile })).status, 401)
})

test('it never joins an account that has a password', async () => {
  await s.post('/api/auth/signup', { email: 'old@example.com', password: 'long enough', ...profile })
  assert.equal((await login(await jwt({ sub: 'g2', email: 'old@example.com' }), { profile, replace: true })).status, 409, 'Google does not run this mailbox')
})

test('the real owner of a mailbox can replace an account someone else opened with it', async () => {
  const email = 'real.owner@gmail.com', password = 'the impostor knows', t = await jwt({ sub: 'g9', email })
  const first = await s.post('/api/auth/signup', { email, password, ...profile, allergens: [], address: '1 Impostor Street' })
  const old = { cookie: first.headers.get('set-cookie')!.split(';')[0]! }, me = (cookie: string) => fetch(s.url + '/api/me', { headers: { cookie } })
  const { token } = await (await s.post('/api/me/mcp-token', {}, old)).json() as any
  await s.post('/api/cart/items', { dish_id: 'D2114' }, old)
  assert.equal((await (await login(t)).json() as any).replaces, true)
  assert.equal((await (await login(t, { profile })).json() as any).replaces, true, 'nothing happens until they agree')
  assert.equal((await me(old.cookie)).status, 200)

  const [made, twice] = await Promise.all([login(t, { profile, replace: true }), login(t, { profile, replace: true })])
  const cookie = made.headers.get('set-cookie')!.split(';')[0]!, { user } = await made.json() as any
  assert.deepEqual([user.email, user.address, user.allergens], [email, '12 MG Road', ['peanut']])
  assert.equal((await twice.json() as any).user.id, user.id, 'two clicks make one account')
  assert.equal((await s.post('/api/auth/login', { email, password })).status, 401)
  assert.equal((await me(old.cookie)).status, 401)
  assert.equal((await s.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' })).status, 401)
  assert.deepEqual((await (await fetch(s.url + '/api/cart', { headers: { cookie } })).json() as any).items, [])
  assert.equal((await s.post('/api/auth/signup', { email, password, ...profile })).status, 409, 'the impostor cannot come back')
})

test('staff can use it too, and it is off without a client id', async () => {
  const path = '/api/partner/google', t = await jwt({ sub: 'g3', email: 'boss@example.com', name: 'Boss' })
  assert.equal((await login(t, {}, path)).status, 404)
  assert.deepEqual(await (await login(t, { restaurant_id: 'R085' }, path)).json(), { role: 'manager' })
  assert.deepEqual(await (await login(t, {}, path)).json(), { role: 'manager' })
  const plain = await startServer()
  assert.equal((await plain.post('/api/auth/google', { credential: t })).status, 404)
  await plain.stop()
})
