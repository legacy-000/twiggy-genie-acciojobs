import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { readMapsLink, readMapsUrl } from '../src/places.ts'
import { startServer, type Server } from './helpers.ts'

let s: Server, n = 0
before(async () => { s = await startServer() })
after(() => s.stop())
const join = async () => (await s.post('/api/auth/signup', { email: `p${n++}@example.com`, password: 'long enough', diet: 'veg', city: 'Pune', address: '12 MG Road' })).headers.get('set-cookie')!.split(';')[0]!
const home = { label: 'Home', city: 'Bengaluru', address: '12 Forum Lane, Koramangala', lat: 12.9352, lng: 77.6245 }
const ask = async (cookie: string, method = 'GET', path = '') => (await fetch(`${s.url}/api/me/places${path}`, { method, headers: { cookie } })).json() as any

test('addresses are saved, replaced by name, removed, and private', async () => {
  const [a, b] = [await join(), await join()]
  assert.equal((await s.post('/api/me/places', home, { cookie: a })).status, 201)
  await s.post('/api/me/places', { ...home, address: '14 Forum Lane' }, { cookie: a })
  const { places } = await ask(a)
  assert.deepEqual(places.map((p: any) => [p.label, p.address, p.lat]), [['Home', '14 Forum Lane', 12.9352]])
  assert.deepEqual((await ask(b)).places, [])
  await ask(b, 'DELETE', `/${places[0].id}`)
  assert.equal((await ask(a)).places.length, 1, 'someone else cannot remove it')
  assert.deepEqual((await ask(a, 'DELETE', `/${places[0].id}`)).places, [])
})

test('saved addresses are checked and limited, and closed to assistants', async () => {
  const cookie = await join()
  assert.equal((await s.post('/api/me/places', { ...home, city: 'Pune' }, { cookie })).status, 400, 'the spot is not in Pune')
  for (let i = 0; i < 10; i++) assert.equal((await s.post('/api/me/places', { ...home, label: `Place ${i}` }, { cookie })).status, 201)
  assert.equal((await s.post('/api/me/places', { ...home, label: 'One more' }, { cookie })).status, 409)
  assert.equal((await fetch(`${s.url}/api/me/places`, { headers: { Authorization: `Bearer ${await s.token()}` } })).status, 401)
})

test('Google Maps links give the pin, not the middle of the screen', () => {
  const read = (u: string) => readMapsUrl(new URL(u))
  assert.deepEqual(read('https://www.google.com/maps/place/Forum/@12.9,77.6,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d12.9345!4d77.6112'), { lat: 12.9345, lng: 77.6112 })
  assert.deepEqual(read('https://www.google.com/maps/@12.9716,77.5946,15z'), { lat: 12.9716, lng: 77.5946 })
  assert.deepEqual(read('https://maps.google.com/?q=19.0760,72.8777'), { lat: 19.076, lng: 72.8777 })
  assert.deepEqual(read('https://www.google.com/maps/search/12.93,+77.62?entry=tts'), { lat: 12.93, lng: 77.62 })
  assert.deepEqual(read('https://www.google.com/maps/search/?api=1&query=18.52%2C73.85'), { lat: 18.52, lng: 73.85 })
  assert.deepEqual(read('https://www.google.com/maps/place/Lalbagh+Botanical+Garden/data=!4m2!3m1!1s0x3b:0x1'), { name: 'Lalbagh Botanical Garden' })
  assert.equal(read('https://www.google.com/maps'), undefined)
})

test('short links are followed only on Google’s own short hosts', async () => {
  const asked: string[] = []
  const to = (location: string) => (async (u: URL) => { asked.push(u.hostname); return new Response(null, { status: 302, headers: { location } }) }) as unknown as typeof fetch
  assert.deepEqual(await readMapsLink(' https://maps.app.goo.gl/abc ', to('https://www.google.com/maps/place/X/data=!3d12.9!4d77.6')), { lat: 12.9, lng: 77.6 })
  await assert.rejects(readMapsLink('https://maps.app.goo.gl/abc', to('http://169.254.169.254/latest')), { code: 'bad_maps_link' })
  assert.deepEqual(asked, ['maps.app.goo.gl', 'maps.app.goo.gl'], 'the address it pointed to was never contacted')
  for (const bad of ['hello', 'http://localhost:3000/', 'http://maps.app.goo.gl/abc', 'https://google.com.evil.test/maps?q=1,2', 'https://maps.app.goo.gl:8080/x']) await assert.rejects(readMapsLink(bad, to('https://www.google.com/maps/@1,2,3z')), { code: 'bad_maps_link' })
  assert.equal(asked.length, 2)
  assert.equal((await s.post('/api/maps-link', { url: 'https://maps.google.com/?q=12.9,77.6' })).status, 200)
})
