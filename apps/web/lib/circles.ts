// Circles (docs/adr/0053): a private place for each set and each whole school,
// where only the people in it read and write. The API decides who is in one;
// these are the pages' words and addresses, kept here so they can be tested.

export type CircleKind = 'set' | 'all_years'

/** One of your circles, as GET /v1/circles and /v1/circles/:id give it. */
export type Circle = {
  id: string
  kind: CircleKind
  /** The year the set finished; null for the all-years circle. */
  year: number | null
  /** "Seventh-day Adventist Secondary School, Eleyi · 2009 set". */
  name: string
  school: { slug: string; name: string }
  /** How many are in it now, you included. */
  members: number
  /** False after "Leave this circle", until "Join again". */
  joined: boolean
  /** "Show in my Following feed". */
  inFollowing: boolean
  /** When its newest post was written, if it has any you could see. */
  lastPostAt: string | null
}

/** The circle a post was written in, as a post (and a notification's post) carries it. */
export type PostCircle = { id: string; name: string; school: string }

/** Why the API refused something about a circle. */
export type CircleRefusal = 'not_in_circle' | 'left_circle' | 'adults_only'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A circle's address is its ID; anything else is not a circle. */
export const isCircleId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export const circleHref = (id: string) => `/circles/${encodeURIComponent(id)}`

export const circlePeopleHref = (id: string) => `${circleHref(id)}/people`

/**
 * "Just you so far", "2 people": everyone in it, you included. For someone who left it
 * (`joined` false) the count no longer holds them: "No one now", "1 person", "2 people".
 */
export function circleMembersText(members: number, joined = true): string {
  if (!joined) {
    if (members <= 0) return 'No one now'
    return members === 1 ? '1 person' : `${members.toLocaleString('en-NG')} people`
  }
  if (members <= 1) return 'Just you so far'
  return `${members.toLocaleString('en-NG')} people`
}

/** Who can see what is posted in a circle, said plainly, as ADR 0053 asks. */
export function circlePrivacyText(circle: Pick<Circle, 'kind' | 'year' | 'school'>): string {
  const who =
    circle.kind === 'set'
      ? `people who added ${circle.school.name} and finished there in ${circle.year}`
      : `people who added ${circle.school.name} and chose Anyone from this school`
  return `Only ${who} can see what is posted here. HeyNaija doesn’t check who went where, so anyone can add a school.`
}

/** What an empty circle says: who will join it. */
export function circleAloneText(circle: Pick<Circle, 'kind' | 'year' | 'school'>): string {
  return circle.kind === 'set'
    ? `No one else is in this circle yet. Anyone who adds ${circle.school.name} with ${circle.year} as their last year, and lets their years find them, joins it.`
    : `No one else is in this circle yet. Anyone who adds ${circle.school.name} and chooses Anyone from this school joins it.`
}

/** The composer's line under a post, an update or a reply in a circle. */
export function circleComposerText(name: string, what: 'post' | 'reply' | 'update'): string {
  const which = what === 'reply' ? 'Replies here stay' : what === 'update' ? 'Updates stay' : 'This post stays'
  return `${which} in ${name}. Only the people in it can see ${what === 'post' ? 'it' : 'them'}.`
}

/** Words for a page the API refused, by its code. */
export function circleRefusalText(code: CircleRefusal): { title: string; detail: string } {
  switch (code) {
    case 'left_circle':
      return { title: 'You left this circle', detail: 'Join it again to see its posts and people.' }
    case 'adults_only':
      return { title: 'Circles are for adults', detail: 'Circles are for members aged 18 and over.' }
    case 'not_in_circle':
      return {
        title: 'You’re not in this circle',
        detail:
          'A circle is only for the people who added its school with the same years. If you were there, add the school with your years and choose who can find you.',
      }
  }
}

/** The posting refusals about circles, in the member's words; null for any other code. */
export function circlePostRefusal(code: unknown): string | null {
  switch (code) {
    case 'not_in_circle':
      return 'You are not in this circle, so you can’t post in it.'
    case 'left_circle':
      return 'You left this circle. Join it again to post in it.'
    case 'adults_only':
      return 'Circles are for members aged 18 and over.'
    case 'circle_quote':
      return 'A post in a circle can’t be quoted, and can’t quote another post.'
    case 'circle_community':
      return 'A post in a circle can’t also be in a community.'
    case 'circle_mismatch':
      return 'This conversation isn’t in that circle.'
    case 'circle_repost':
      return 'A post in a circle can’t be reposted.'
    default:
      return null
  }
}

/** Your circles in the order the page lists them: the ones you are in, newest post first, then the ones you left. */
export function sortCircles(circles: Circle[]): { joined: Circle[]; left: Circle[] } {
  const newest = (a: Circle, b: Circle) =>
    (b.lastPostAt ?? '').localeCompare(a.lastPostAt ?? '') || a.name.localeCompare(b.name, 'en')
  return {
    joined: circles.filter((c) => c.joined).sort(newest),
    left: circles.filter((c) => !c.joined).sort((a, b) => a.name.localeCompare(b.name, 'en')),
  }
}

/** A school's circles you are in, its set's first. */
export function circlesAt(circles: Circle[], slug: string): Circle[] {
  return circles
    .filter((c) => c.school.slug === slug)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'set' ? -1 : 1))
}

/** The short name of a circle at a school whose name is already shown: "2009 set" or "All years". */
export const circleShortName = (circle: Pick<Circle, 'kind' | 'year'>) =>
  circle.kind === 'set' ? `${circle.year} set` : 'All years'

/** What a circle's page says after one of its actions (`?done=`), or null. */
export function circleDoneText(done: unknown): string | null {
  switch (done) {
    case 'left':
      return 'You left this circle. Its posts and people are hidden from you until you join again.'
    case 'joined':
      return 'You’re back in this circle.'
    case 'following_on':
      return 'This circle’s posts will show in your Following feed.'
    case 'following_off':
      return 'This circle’s posts won’t show in your Following feed. They stay here.'
    case 'busy':
      return 'You’ve done that a lot in a short time. Wait a minute and try again.'
    case 'failed':
      return 'That didn’t work. Try again.'
    default:
      return null
  }
}

/** What to write in a circle's box: to the set, or to everyone from the school. */
export const circlePlaceholder = (circle: Pick<Circle, 'kind' | 'year' | 'school'>) =>
  circle.kind === 'set' ? `Say something to your ${circle.year} set` : `Say something to everyone from ${circle.school.name}`
