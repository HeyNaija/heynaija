// Cloudflare's runtime refuses a main module that exports anything but its handlers and
// Durable Object classes; the tests' runtime does not, so this checks it.

import { expect, it } from 'vitest'
import * as main from '../src/worker'

it('the main module exports only its handlers and the Durable Object', () => {
  expect(Object.keys(main).sort()).toEqual(['StatusStore', 'default'])
})
