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
  assert.deepEqual(await (await login(await jwt())).json(), { needs_profile: true, email: 'gita@example.com', name: 'Gita' })
  const made = await login(await jwt(), { profile }), { user } = await made.json() as any
  assert.deepEqual([user.name, user.allergens, !!made.headers.get('set-cookie')], ['Gita', ['peanut'], true])
  assert.equal((await (await login(await jwt({ email: 'new@example.com' }))).json() as any).user.id, user.id) // the Google id counts, not the email
  assert.equal((await s.post('/api/auth/login', { email: 'gita@example.com', password: '' })).status, 401)
})

test('forged, expired and misdirected tokens are refused', async () => {
  const bad = [jwt({}, { key: fake.privateKey }), jwt({}, { aud: 'another-app' }), jwt({}, { iss: 'https://evil.example' }), jwt({}, { exp: '-1h' }), jwt({ email_verified: false }), Promise.resolve('a.b.c')]
  for (const t of bad) assert.equal((await login(await t, { profile })).status, 401)
})

test('it never takes over an account that has a password', async () => {
  await s.post('/api/auth/signup', { email: 'old@example.com', password: 'long enough', ...profile })
  assert.equal((await login(await jwt({ sub: 'g2', email: 'old@example.com' }), { profile })).status, 409)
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
