import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { ageAssurances, members } from '@heynaija/db'
import { HttpException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { Env } from '../env.js'
import { GovernanceService } from '../governance/governance.service.js'
import { InvitesService } from '../invites/invites.service.js'
import { MembersService } from '../members/members.service.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { AuthController } from './auth.controller.js'

const secret = 'w'.repeat(32)
const unsaved = '00000000-0000-0000-0000-000000000000'
const invites = new InvitesService(db)
const env = {
  KRATOS_WEBHOOK_SECRET: secret,
  NIN_VERIFICATION_ENABLED: false,
  BINDING_GOVERNANCE_VOTING_ENABLED: false,
  UNDER_18_ACCOUNTS_ENABLED: false,
  BIRTH_DATE_ENABLED: false,
} as Env

// The inviteOnly flag as an admin may set it: on (as in every environment by
// default), or off to let people join without a code. Only `onForAnyone` is read.
const flagsWith = (inviteOnly: boolean) => ({ onForAnyone: async (key: string) => key !== 'inviteOnly' || inviteOnly }) as never
const inviteOnly = flagsWith(true)

// Only the registration webhooks are exercised, so the services they do not use are left out.
const controllerFor = (settings: Env, flags = inviteOnly) =>
  new AuthController(
    invites,
    {} as never,
    {} as never,
    new MemoryRateLimiter(),
    settings,
    db,
    {} as never,
    new MembersService(db),
    new GovernanceService(db, settings),
    flags,
    {} as never,
    {} as never,
  )

// Today: the 18+ beta, with the "I am 18 or older" box.
const controller = controllerFor(env)
// The same controller with dates of birth asked again, and then with under-18
// accounts open too (ADR 0020 sections 1 and 5). env.ts refuses to start with
// either set; this is how the API behaves the day a lock is lifted in review.
const datedController = controllerFor({ ...env, BIRTH_DATE_ENABLED: true } as Env)
const openController = controllerFor({ ...env, BIRTH_DATE_ENABLED: true, UNDER_18_ACCOUNTS_ENABLED: true } as Env)
// Today's settings with joining open to anyone: the inviteOnly flag off.
const noInviteController = controllerFor(env, flagsWith(false))

/** The message Kratos would show on the signup form, or null if the signup may go ahead. */
const refusal = async (body: object, by = controller): Promise<string | null> => {
  try {
    await by.registration(secret, body)
    return null
  } catch (err) {
    assert.ok(err instanceof HttpException)
    assert.equal(err.getStatus(), 400)
    const response = err.getResponse() as { messages: { messages: { text: string }[] }[] }
    return response.messages[0]!.messages[0]!.text
  }
}

before(migrate)
beforeEach(reset)
after(() => pool.end())

/** A date of birth for someone `years` old today, with a day to spare either way. */
const bornYearsAgo = (years: number, days = 0) => {
  const date = new Date()
  date.setUTCFullYear(date.getUTCFullYear() - years)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

test('during the 18+ beta, a signup needs the "18 or older" box', async () => {
  const code = await invites.create()
  const body = { identity_id: unsaved, invite_code: code, handle: 'newcomer' }
  assert.match((await refusal(body))!, /confirm you are 18 or older/)
  assert.match((await refusal({ ...body, adult_declared: false }))!, /confirm you are 18 or older/)
  assert.equal(await refusal({ ...body, adult_declared: true }), null)
  // The box's cookie value, from a Kratos still on the body that called it a date.
  assert.equal(await refusal({ ...body, birth_date: '18-plus' }), null)
})

test('a date of birth from an app is still checked: under 18 is refused, and no date is no answer', async () => {
  const code = await invites.create()
  const body = { identity_id: unsaved, invite_code: code, handle: 'newcomer' }
  assert.equal(await refusal({ ...body, birth_date: bornYearsAgo(18, -2) }), null)
  assert.match((await refusal({ ...body, birth_date: bornYearsAgo(18, 2) }))!, /aged 18 and over/)
  assert.match((await refusal({ ...body, birth_date: bornYearsAgo(12) }))!, /aged 18 and over/)
  assert.match((await refusal({ ...body, birth_date: '1990-02-30' }))!, /confirm you are 18 or older/)
})

test('once the account exists, the box is recorded as 18 or older, and a date from an app is not kept', async () => {
  const code = await invites.create({ maxUses: 2 })
  const ticked = randomUUID()
  const dated = randomUUID()
  assert.deepEqual(await controller.registered(secret, { identity_id: ticked, invite_code: code, handle: 'ticked', adult_declared: true }), { redeemed: true })
  assert.deepEqual(await controller.registered(secret, { identity_id: dated, invite_code: code, handle: 'dated', birth_date: '1990-03-27' }), { redeemed: true })
  for (const id of [ticked, dated]) {
    const [row] = await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, id))
    assert.equal(row!.method, 'self_declared')
    assert.equal(row!.band, '18_plus')
    assert.equal(row!.birthDate, null)
  }
})

test('while dates of birth are asked, a signup without one is refused', async () => {
  const code = await invites.create()
  const body = { identity_id: unsaved, invite_code: code, handle: 'newcomer' }
  assert.match((await refusal(body, datedController))!, /enter your date of birth/)
  assert.match((await refusal({ ...body, birth_date: '' }, datedController))!, /enter your date of birth/)
  assert.match((await refusal({ ...body, birth_date: '1990-02-30' }, datedController))!, /enter your date of birth/)
  assert.equal(await refusal({ ...body, birth_date: '1990-03-27' }, datedController), null)
})

test('while dates of birth are asked, anyone under 18 is refused, and nobody under 13 ever', async () => {
  const code = await invites.create()
  const body = { identity_id: unsaved, invite_code: code, handle: 'newcomer' }
  assert.equal(await refusal({ ...body, birth_date: bornYearsAgo(18, -2) }, datedController), null)
  assert.match((await refusal({ ...body, birth_date: bornYearsAgo(18, 2) }, datedController))!, /aged 18 and over/)
  assert.match((await refusal({ ...body, birth_date: bornYearsAgo(12) }, datedController))!, /aged 18 and over/)
})

test('while dates of birth are asked, the "18 or older" box alone lets nobody join', async () => {
  const code = await invites.create()
  const body = { identity_id: unsaved, invite_code: code, handle: 'newcomer' }
  assert.match((await refusal({ ...body, adult_declared: true }, datedController))!, /enter your date of birth/)
  // The box's cookie value is not a date.
  assert.match((await refusal({ ...body, birth_date: '18-plus' }, datedController))!, /enter your date of birth/)
})

test('the invite is still checked first', async () => {
  const body = { identity_id: unsaved, invite_code: 'HN-NOPE-NOPE-NOPE', handle: 'newcomer', birth_date: '1990-03-27' }
  assert.match((await refusal(body))!, /invite code is not valid/)
})

test('/join can ask whether a date of birth may join, without anything being kept', async () => {
  const ask = (birthDate: unknown) => controller.checkAge({ ip: '203.0.113.9', headers: {} } as never, { birthDate })
  assert.deepEqual(await ask('1990-03-27'), { outcome: 'allowed', joinAge: 18 })
  assert.deepEqual(await ask(bornYearsAgo(16)), { outcome: 'too_young', joinAge: 18 })
  assert.deepEqual(await ask(bornYearsAgo(10)), { outcome: 'too_young', joinAge: 18 })
  assert.deepEqual(await ask('2999-01-01'), { outcome: 'not_a_date', joinAge: 18 })
  assert.deepEqual(await ask(42), { outcome: 'not_a_date', joinAge: 18 })
  assert.equal((await db.select().from(ageAssurances)).length, 0)
})

test('what /join asks follows the switches: the 18+ box now, a date of birth if they come back, 13 once under-18 accounts open', async () => {
  assert.deepEqual(await controller.joinAgeNow(), { joinAge: 18, asksBirthDate: false, needsInvite: true })
  assert.deepEqual(await datedController.joinAgeNow(), { joinAge: 18, asksBirthDate: true, needsInvite: true })
  assert.deepEqual(await openController.joinAgeNow(), { joinAge: 13, asksBirthDate: true, needsInvite: true })
})

test('with the inviteOnly flag off, /join and the apps are told no invite code is needed', async () => {
  assert.deepEqual(await noInviteController.joinAgeNow(), { joinAge: 18, asksBirthDate: false, needsInvite: false })
})

test('with the inviteOnly flag off, a signup needs no invite code; the age and handle are still checked', async () => {
  const body = { identity_id: unsaved, handle: 'newcomer', adult_declared: true }
  assert.equal(await refusal({ ...body, invite_code: '' }, noInviteController), null)
  // What an app already on a phone sends: whatever was typed in its code box.
  assert.equal(await refusal({ ...body, invite_code: 'HN-NOPE-NOPE-NOPE' }, noInviteController), null)
  assert.match((await refusal({ ...body, invite_code: '', adult_declared: false }, noInviteController))!, /confirm you are 18 or older/)
  assert.match((await refusal({ ...body, invite_code: '', adult_declared: false, birth_date: bornYearsAgo(16) }, noInviteController))!, /aged 18 and over/)
  // The same signup while joining needs an invite.
  assert.match((await refusal({ ...body, invite_code: '' }))!, /invite code is not valid/)
})

test('with the inviteOnly flag off, the account joins without a code, its age is recorded, and a code that came along is spent', async () => {
  const plain = randomUUID()
  assert.deepEqual(await noInviteController.registered(secret, { identity_id: plain, invite_code: '', handle: 'plain', adult_declared: true }), { redeemed: false })
  const [row] = await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, plain))
  assert.equal(row!.band, '18_plus')
  assert.equal(await invites.hasRedeemed(plain), false)

  // An invite link still says where someone came from.
  const code = await invites.create()
  const linked = randomUUID()
  assert.deepEqual(await noInviteController.registered(secret, { identity_id: linked, invite_code: code, handle: 'linked', adult_declared: true }), { redeemed: true })
  assert.equal(await invites.hasRedeemed(linked), true)
  // Used up, or never a code: joined all the same.
  const late = randomUUID()
  assert.deepEqual(await noInviteController.registered(secret, { identity_id: late, invite_code: code, handle: 'late', adult_declared: true }), { redeemed: false })
  assert.equal((await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, late))).length, 1)
})

test('while joining needs an invite, an account that could not spend one has no age recorded', async () => {
  const id = randomUUID()
  assert.deepEqual(await controller.registered(secret, { identity_id: id, invite_code: 'HN-NOPE-NOPE-NOPE', handle: 'nope', adult_declared: true }), { redeemed: false })
  assert.equal((await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, id))).length, 0)
})

test('checking a code: a wrong one is refused while joining needs an invite; with the flag off, any code will do', async () => {
  const check = (by: AuthController, code: unknown) => by.checkInvite({ ip: '203.0.113.9', headers: {} } as never, { code })
  const code = await invites.create()
  assert.deepEqual(await check(controller, code), { usable: true })
  assert.deepEqual(await check(controller, 'HN-NOPE-NOPE-NOPE'), { usable: false })
  assert.deepEqual(await check(noInviteController, 'HN-NOPE-NOPE-NOPE'), { usable: true })
  assert.deepEqual(await check(noInviteController, 'anything'), { usable: true })
})

test('once under-18 accounts are open, 13 to 17 year olds join and are recorded as under 18; nobody under 13 ever', async () => {
  const ask = (birthDate: unknown) => openController.checkAge({ ip: '203.0.113.9', headers: {} } as never, { birthDate })
  assert.deepEqual(await ask(bornYearsAgo(15)), { outcome: 'allowed', joinAge: 13 })
  assert.deepEqual(await ask(bornYearsAgo(13, -2)), { outcome: 'allowed', joinAge: 13 })
  assert.deepEqual(await ask(bornYearsAgo(13, 2)), { outcome: 'too_young', joinAge: 13 })

  const code = await invites.create({ maxUses: 2 })
  const body = { identity_id: unsaved, invite_code: code, handle: 'teen' }
  assert.equal(await refusal({ ...body, birth_date: bornYearsAgo(15) }, openController), null)
  assert.match((await refusal({ ...body, birth_date: bornYearsAgo(12) }, openController))!, /aged 13 and over/)

  const teen = randomUUID()
  const born = bornYearsAgo(15)
  assert.deepEqual(await openController.registered(secret, { identity_id: teen, invite_code: code, handle: 'teen', birth_date: born }), { redeemed: true })
  const [row] = await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, teen))
  assert.equal(row!.band, 'under_18')
  assert.equal(row!.birthDate, born)
  assert.equal(row!.method, 'self_declared')
})

test('a wrong webhook secret is turned away before anything else', async () => {
  await assert.rejects(controller.registration('nope', {}), (err: unknown) => err instanceof HttpException && err.getStatus() === 401)
})

test('while dates of birth are asked, once the account exists the date is recorded with the invite', async () => {
  const code = await invites.create({ maxUses: 3 })
  const adult = randomUUID()
  const older = randomUUID()
  assert.deepEqual(await datedController.registered(secret, { identity_id: adult, invite_code: code, handle: 'adult', birth_date: '1990-03-27' }), { redeemed: true })
  // A body with no date (which the first hook refuses) still redeems, but records nothing;
  // the member is asked for their date before they can use the app.
  assert.deepEqual(await datedController.registered(secret, { identity_id: older, invite_code: code, handle: 'older' }), { redeemed: true })

  const [row] = await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, adult))
  assert.equal(row!.method, 'self_declared')
  assert.equal(row!.band, '18_plus')
  assert.equal(row!.birthDate, '1990-03-27')
  assert.equal((await db.select().from(ageAssurances).where(eq(ageAssurances.memberId, older))).length, 0)
})

const settingsRefusal = async (body: object): Promise<string | null> => {
  try {
    await controller.settings(secret, body)
    return null
  } catch (err) {
    assert.ok(err instanceof HttpException)
    const response = err.getResponse() as { messages: { instance_ptr: string; messages: { text: string }[] }[] }
    assert.equal(response.messages[0]!.instance_ptr, '#/traits/handle')
    return response.messages[0]!.messages[0]!.text
  }
}

test('a rename in Settings holds the old handle, except that an account waiting to be deleted keeps its own', async () => {
  const id = randomUUID()
  await db.insert(members).values({ id, handle: 'ada' })
  assert.equal(await settingsRefusal({ identity_id: id, handle: 'ada', previous_handle: 'ada' }), null)
  assert.equal(await settingsRefusal({ identity_id: id, handle: 'ada_new', previous_handle: 'ada' }), null)
  assert.equal(await new MembersService(db).handleHeld('ada', null), true)

  await db.update(members).set({ handle: 'ada_new', active: false, deletionRequestedAt: new Date() }).where(eq(members.id, id))
  assert.match((await settingsRefusal({ identity_id: id, handle: 'ada_newer', previous_handle: 'ada_new' }))!, /being deleted/)
  assert.equal(await new MembersService(db).handleHeld('ada_new', null), false, 'nothing was held for a rename that did not happen')
  // Other changes in Settings still go through.
  assert.equal(await settingsRefusal({ identity_id: id, handle: 'ada_new', previous_handle: 'ada_new' }), null)
})
