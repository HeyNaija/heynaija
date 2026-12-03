import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Db } from '@heynaija/db'
import type { AppEnv } from '../env.js'
import { FeatureFlags, type Snapshot } from '../flags/feature-flags.js'
import { invitesRequired } from './invite-only.js'

/** Flags for `env` with these overrides, read from no database. */
const flagsFor = (env: AppEnv, overrides: Snapshot = new Map()) =>
  new FeatureFlags({} as Db, env, { load: async () => overrides })

test('joining needs an invite by default, in every environment', async () => {
  for (const env of ['development', 'staging', 'production'] as const) {
    assert.equal(await invitesRequired(flagsFor(env)), true, env)
  }
})

test('an admin turning inviteOnly off lets people join without one; on again, it is needed again', async () => {
  assert.equal(await invitesRequired(flagsFor('production', new Map([['inviteOnly', { enabled: false, allow: new Set() }]]))), false)
  assert.equal(await invitesRequired(flagsFor('production', new Map([['inviteOnly', { enabled: true, allow: new Set() }]]))), true)
})

test('a list of members counts as on, so a list never opens joining by accident', async () => {
  const listed = new Map([['inviteOnly', { enabled: null, allow: new Set(['00000000-0000-0000-0000-000000000001']) }]])
  assert.equal(await invitesRequired(flagsFor('production', listed)), true)
})

test('without the flags, joining needs an invite', async () => {
  assert.equal(await invitesRequired(undefined), true)
})
