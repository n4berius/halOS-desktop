// The text of the pairing code, as the camera reads it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPairing } from '../src/pair.ts'

test('a pairing code gives the address and the code', () => {
  assert.deepEqual(readPairing('halos://pair?host=halos.local&code=12345678'), { address: 'halos.local', code: '12345678' })
  assert.deepEqual(readPairing('halos://pair?host=%5Bfd00%3A%3A2%5D%3A9000&code=12345678'), { address: '[fd00::2]:9000', code: '12345678' })
})

test('other codes are not taken', () => {
  for (const text of ['https://example.com/?host=a&code=1', 'halos://pair?host=halos.local', 'halos://pair?code=12345678', 'WIFI:S:home;;', '']) {
    assert.equal(readPairing(text), null, text)
  }
})
