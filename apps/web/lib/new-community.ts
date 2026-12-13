// A community a site moderator makes from the moderation page. The API checks
// the same limits (apps/api/src/moderation/moderation.controller.ts).

export const COMMUNITY_NAME_MAX = 50
export const COMMUNITY_DESCRIPTION_MAX = 300
export const COMMUNITY_RULES_MAX = 2000
/** The longest address: the part after /c/. */
export const COMMUNITY_ADDRESS_MAX = 40

/**
 * The address a name suggests: "UNN Physics & Astronomy" gives
 * unn-physics-and-astronomy. Accents are dropped, anything between words becomes
 * one hyphen, and a long name is cut after the last word that fits.
 */
export function communityAddress(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  let address = ''
  for (const word of words) {
    const longer = address ? `${address}-${word}` : word
    if (longer.length > COMMUNITY_ADDRESS_MAX) break
    address = longer
  }
  // One word longer than the limit is cut inside the word.
  return address || (words[0] ?? '').slice(0, COMMUNITY_ADDRESS_MAX)
}

/** Whether the API takes this address: 3 to 40 lower-case letters and digits, one hyphen between words. */
export const isCommunityAddress = (address: string): boolean =>
  address.length >= 3 && address.length <= COMMUNITY_ADDRESS_MAX && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(address)

export type NewCommunity = {
  slug: string
  name: string
  description: string
  rules: string
  /** A handle without its @, or empty for no moderator yet. */
  moderator: string
  note: string
}

/**
 * What the form sends, as the API wants it. A handle loses its @ and capitals.
 * An empty address is made from the name, as the field suggested while scripts ran.
 */
export function newCommunityFromForm(form: FormData): NewCommunity {
  const field = (key: string) => String(form.get(key) ?? '')
  const name = field('name').trim()
  return {
    name,
    slug: field('slug').trim().toLowerCase() || communityAddress(name),
    description: field('description').trim(),
    rules: field('rules'),
    moderator: field('moderator').trim().replace(/^@/, '').toLowerCase(),
    note: field('note').trim(),
  }
}
