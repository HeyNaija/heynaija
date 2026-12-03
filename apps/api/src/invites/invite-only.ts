import type { FeatureFlags } from '../flags/feature-flags.js'

/**
 * Whether joining needs an invite code right now: the `inviteOnly` flag
 * (docs/feature-flags.md, docs/adr/0033-switchable-invite-only-signup.md).
 *
 * Read for everyone, not per member: the person joining is not a member yet. A
 * list of members counts as on, so a list never opens sign-up by accident.
 * Without the flags (some tests build the guard without them), joining needs a code.
 */
export async function invitesRequired(flags?: Pick<FeatureFlags, 'onForAnyone'>): Promise<boolean> {
  return flags ? flags.onForAnyone('inviteOnly') : true
}
