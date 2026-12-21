import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ForbiddenException, NotFoundException } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants.js'
import { OptionalSessionGuard, SessionGuard } from '../auth/session.guard.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { FindYourSetGuard } from '../schools/schools.controller.js'
import { NOT_IN_CIRCLE } from './circle-errors.js'
import { CirclesController } from './circles.controller.js'
import type { CirclesService } from './circles.service.js'

// The HTTP side of circles (docs/adr/0053): behind the Find your set flag, and a
// circle someone is not in answers the same as one that is not there to a prober.

const ada = { member: { id: 'ada-id', handle: 'ada' } } as never

test('every route is behind the flag, checked before sign-in, then signed in', () => {
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, CirclesController), [OptionalSessionGuard, FindYourSetGuard, SessionGuard])
})

test('a malformed address is a 404 before the service is asked; not being in it is a 403 with its code', async () => {
  let asked = 0
  const circles = {
    circle: async () => {
      asked++
      throw NOT_IN_CIRCLE()
    },
  } as unknown as CirclesService
  const controller = new CirclesController(circles, new MemoryRateLimiter())
  await assert.rejects(controller.circle(ada, 'not-a-uuid'), NotFoundException)
  assert.equal(asked, 0)
  await assert.rejects(controller.circle(ada, '6f1c2a5e-8b1d-4c1e-9f7a-2d3b4c5d6e7f'), (err: unknown) => {
    assert.ok(err instanceof ForbiddenException || (err as { getStatus?: () => number }).getStatus?.() === 403)
    assert.deepEqual((err as { getResponse: () => unknown }).getResponse(), { code: 'not_in_circle', message: 'You are not in this circle.' })
    return true
  })
})
