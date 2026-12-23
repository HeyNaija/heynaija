import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { SeedList } from '../school-seed.js'
import collegesOfEducation from './colleges-of-education.json' with { type: 'json' }
import polytechnics from './polytechnics.json' with { type: 'json' }
import unitySchools from './unity-schools.json' with { type: 'json' }
import universities from './universities.json' with { type: 'json' }

/**
 * The public lists of schools the import adds (docs/adr/0054), in the order it adds
 * them. To add a list: put its file in this folder in the same form, with a `list`
 * name of its own, and add it here. Running the import again adds only what is new.
 */
export const SEED_LISTS = [universities, polytechnics, collegesOfEducation, unitySchools] as SeedList[]

/**
 * The long lists, made from GRID3's by apps/api/lists/make-grid3-lists.mjs
 * (docs/adr/0057): over 100,000 schools, so read only when they are asked for. They
 * come after the others, whose schools they leave out.
 */
export const readLongLists = (): SeedList[] =>
  ['secondary-schools', 'primary-schools'].map((name) =>
    JSON.parse(gunzipSync(readFileSync(new URL(`../../../lists/${name}.json.gz`, import.meta.url))).toString('utf8')),
  )
