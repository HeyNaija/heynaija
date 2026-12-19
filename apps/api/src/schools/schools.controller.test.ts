import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConflictException, type ExecutionContext, HttpException, NotFoundException } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants.js'
import { OptionalSessionGuard, SessionGuard } from '../auth/session.guard.js'
import type { FeatureFlags } from '../flags/feature-flags.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import type { SchoolPeopleService } from './school-people.js'
import type { SchoolChangesService } from './school-changes.js'
import { FindYourSetGuard, OwnSchoolsController, SchoolChangesController, SchoolsController } from './schools.controller.js'
import { PossibleDuplicatesError, SchoolRefusedError, type SchoolsService } from './schools.service.js'

// The HTTP side of Find your set (docs/adr/0050): hidden while the flag is off,
// and refusals a page or app can tell apart.

const contextFor = (req: object) => ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext

const flags = (on: { member?: boolean; anyone?: boolean }) =>
  ({ isEnabled: async () => on.member ?? false, onForAnyone: async () => on.anyone ?? false }) as unknown as FeatureFlags

const ada = { member: { id: 'ada-id', handle: 'ada' }, method: 'GET', url: '/v1/schools/places' }

test('every route is behind the flag, checked before sign-in, then signed in', () => {
  for (const controller of [SchoolsController, OwnSchoolsController, SchoolChangesController]) {
    assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, controller), [OptionalSessionGuard, FindYourSetGuard, SessionGuard])
  }
})

test('while the flag is off for the caller, a route answers as if it were not there', async () => {
  assert.equal(await new FindYourSetGuard(flags({ member: true })).canActivate(contextFor(ada)), true)
  await assert.rejects(new FindYourSetGuard(flags({ member: false, anyone: true })).canActivate(contextFor(ada)), NotFoundException)
  // Signed out: on for anyone gets through to SessionGuard's 401; off for everyone is a 404.
  const visitor = { method: 'GET', url: '/v1/schools/places' }
  assert.equal(await new FindYourSetGuard(flags({ anyone: true })).canActivate(contextFor(visitor)), true)
  await assert.rejects(new FindYourSetGuard(flags({ anyone: false })).canActivate(contextFor(visitor)), NotFoundException)
})

test('a school that may already be here is a 409 with the matches; refusals keep their code and words', async () => {
  const match = { slug: 'sda-eleyi', kind: 'secondary_school', name: 'SDA', place: null, operating: 'open', closedYear: null, people: 0, mine: false } as const
  const schools = {
    create: async () => {
      throw new PossibleDuplicatesError([match])
    },
  } as unknown as SchoolsService
  const controller = new SchoolsController(schools, new MemoryRateLimiter())
  const body = {
    kind: 'secondary_school',
    name: 'SDA Sec Sch',
    place: { state: 'osun', town: 'Eleyi' },
    entry: { startYear: 2003, endYear: 2009 },
  }
  await assert.rejects(controller.create({ member: ada.member } as never, body), (err: unknown) => {
    assert.ok(err instanceof ConflictException)
    assert.deepEqual(err.getResponse(), { code: 'possible_duplicates', message: 'This school may already be here.', matches: [match] })
    return true
  })

  const refusing = {
    setEntry: async () => {
      throw new SchoolRefusedError('too_many_schools', 'You can add up to 6 schools. Remove one to add another.', 409)
    },
  } as unknown as SchoolsService
  const own = new OwnSchoolsController(refusing, new MemoryRateLimiter(), {} as SchoolPeopleService)
  await assert.rejects(own.set({ member: ada.member } as never, 'sda-eleyi', { startYear: 2003, endYear: 2009 }), (err: unknown) => {
    assert.ok(err instanceof HttpException)
    assert.equal(err.getStatus(), 409)
    assert.deepEqual(err.getResponse(), { code: 'too_many_schools', message: 'You can add up to 6 schools. Remove one to add another.' })
    return true
  })
})

test('changing your years too often at one school is a 429 that says so', async () => {
  const limits = new MemoryRateLimiter()
  const schools = {
    setEntry: async (_member: string, _slug: string, _entry: unknown, countYears: () => Promise<void>) => {
      await countYears()
      return { added: false }
    },
  } as unknown as SchoolsService
  const own = new OwnSchoolsController(schools, limits, {} as SchoolPeopleService)
  const req = { member: ada.member } as never
  for (let i = 0; i < 3; i++) await own.set(req, 'sda-eleyi', { startYear: 2003, endYear: 2009 + i })
  await assert.rejects(own.set(req, 'sda-eleyi', { startYear: 2003, endYear: 2012 }), (err: unknown) => {
    assert.ok(err instanceof HttpException)
    assert.equal(err.getStatus(), 429)
    assert.equal((err.getResponse() as { code: string }).code, 'years_changed_too_often')
    return true
  })
  // Another school has its own count.
  assert.deepEqual(await own.set(req, 'kings-college-lagos', { startYear: 2003, endYear: 2009 }), { added: false })
})

test('more than 10 changes a day is a 429; answering does not count toward it (docs/adr/0052)', async () => {
  const limits = new MemoryRateLimiter()
  const changes = {
    propose: async () => ({ id: 'c' }),
    answer: async () => ({ id: 'c' }),
  } as unknown as SchoolChangesService
  const controller = new SchoolChangesController(changes, limits)
  const req = { member: ada.member } as never
  const body = { what: 'details', after: { kind: 'secondary_school', openedYear: null, operating: 'closed', closedYear: 2011 } }
  for (let i = 0; i < 10; i++) await controller.propose(req, 'sda-eleyi', body)
  await assert.rejects(controller.propose(req, 'sda-eleyi', body), (err: unknown) => err instanceof HttpException && err.getStatus() === 429)
  assert.deepEqual(await controller.vote(req, '3f1c1c9e-5a0e-4f4e-9d3c-0b2b6a8f1e11', { yes: true }), { change: { id: 'c' } })
  // A change id that is not one is not found, before anything else.
  await assert.rejects(controller.vote(req, 'nope', { yes: true }), NotFoundException)
})

test('a change must say what it changes, with the right shape for it', async () => {
  const controller = new SchoolChangesController({ propose: async () => ({}) } as unknown as SchoolChangesService, new MemoryRateLimiter())
  const req = { member: ada.member } as never
  for (const bad of [{ what: 'merge' }, { what: 'name', after: { name: 'x'.repeat(401) } }, { what: 'details', after: { kind: 'castle' } }]) {
    await assert.rejects(controller.propose(req, 'sda-eleyi', bad), (err: unknown) => err instanceof HttpException && err.getStatus() === 400)
  }
})
