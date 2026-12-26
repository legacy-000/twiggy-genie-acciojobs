import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beforeYes, sentences, speakable, withFacts } from '../web/src/spoken.ts'

test('replies are read the way a person would say them', () => {
  assert.equal(speakable('The total is ₹3,430. Order ID TGXYZ12345 is placed.'), 'The total is 3430 rupees. Order ID on your screen is placed.')
  assert.equal(speakable('Order place ho gaya hai! Order ID TGQ54579GP hai.'), 'Order place ho gaya hai! Order ID screen par hai.')
  assert.equal(speakable('Placed (TGXYZ12345).'), 'Placed.')
})

test('a reply is split into sentences as it arrives, never inside a number', () => {
  assert.deepEqual(sentences('Rated 4.5 stars. Shall I'), { ready: ['Rated 4.5 stars.'], rest: 'Shall I' })
  assert.deepEqual(sentences('Rated 4.'), { ready: [], rest: 'Rated 4.' })
  assert.deepEqual(sentences('Ho gaya! Kuch aur? '), { ready: ['Ho gaya!', 'Kuch aur?'], rest: '' })
})

test('before a yes, the checked allergies are always said, and the total if it was missing', () => {
  assert.equal(beforeYes('That is ₹1,272 in all.', 1272, ['peanut'], false), 'I checked it for your peanut allergy.')
  assert.equal(beforeYes('Shall I place it?', 272, [], false), 'The total is ₹272.')
  assert.equal(beforeYes('It costs ₹2720.', 272, ['peanut', 'soy'], true), 'Total ₹272 hai. peanut aur soy ki allergy check kar li hai.')
})

test('the question is the last thing heard', () => {
  assert.equal(withFacts('Added a dosa. Shall I place it?', 'Checked.'), 'Added a dosa. Checked. Shall I place it?')
  assert.equal(withFacts('Added a dosa.', 'Checked.'), 'Added a dosa. Checked.')
})
