import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CITIES as SERVED } from '../src/catalog.ts'
import { CITIES, cityAt, shortAddress } from '../web/src/place.ts'

test('a location picks the city it is in, and nothing outside our cities', () => {
  assert.deepEqual(CITIES, Object.fromEntries(Object.entries(SERVED).map(([c, p]) => [c, [p.lat, p.lng]])), 'the browser and the server know the same cities')
  assert.equal(cityAt(12.9352, 77.6245), 'Bengaluru')
  assert.equal(cityAt(19.2183, 72.9781), 'Mumbai')
  assert.equal(cityAt(48.8566, 2.3522), undefined)
})

test('an address is the street, area and postcode, each once', () => {
  assert.equal(shortAddress({ house_number: '12', road: '1st Cross Road', neighbourhood: 'Ashok Nagar', suburb: 'Ashok Nagar', city: 'Bengaluru', postcode: '560001', country: 'India' }), '12 1st Cross Road, Ashok Nagar, 560001')
  assert.equal(shortAddress(), '')
})
