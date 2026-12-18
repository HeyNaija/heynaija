// Specs that change a feature flag for the whole site while they run (through
// /api/v1/admin/flags). Every other test takes the flags as the environment sets
// them, so a test running beside one of these can find its feature switched off:
// games-dark.spec.ts keeps `games` to one member for a few seconds, and on
// 16 and 29 November 2026 games.spec.ts, running at the same time, lost Games
// partway through ("Games is not open to you yet"). So these run in a project of their own once the rest are done
// (playwright.config.ts), and a run that names one runs it alone (run-cli.ts).
// site-wide.test.ts fails when a spec that switches flags is missing here.

export const SITE_WIDE_FLAG_SPECS = ['games-dark.spec.ts', 'open-signup.spec.ts', 'promises-dark.spec.ts'] as const

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The specs above, as Playwright matches them: against the end of a spec file's path. */
export const SITE_WIDE_FLAGS = new RegExp(`(^|[\\\\/])(${SITE_WIDE_FLAG_SPECS.map(escape).join('|')})$`)
