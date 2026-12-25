import Link from 'next/link'
import { hidePerson, letMyYearsFindMe, unhidePerson } from '@/app/school-actions'
import type { PeopleAnswer } from '@/lib/schools-server'
import {
  emptyPeopleText,
  type PeopleList,
  peopleHref,
  peopleListHint,
  peopleListTitle,
  listSets,
  setsName,
  peopleText,
  type People,
  type SchoolEntry,
  type SchoolPerson,
  whoIsWhoText,
  yearsText,
} from '@/lib/schools'
import { Avatar } from '../avatar'
import { FollowButton } from '../follow-button'
import { FounderBadge } from '../founder-badge'
import { IdentityBadge } from '../identity-badge'
import { OfficialBadge } from '../official-badge'
import { ScrollToSection } from '../scroll-to-section'

// Find your set, step 2 (docs/adr/0051): the people at one of your schools, each
// with Follow and "I don't know this person". Plain forms, so all of it works
// without JavaScript.

/**
 * One person: picture, name and badges, @handle, "Follows you", their years here,
 * Follow, and "I don't know this person", which hides them from your lists here.
 * `back` is the page the hide form returns to.
 */
export function SchoolPersonRow({ person: p, slug, back }: { person: SchoolPerson; slug: string; back: string }) {
  const href = `/u/${encodeURIComponent(p.handle)}`
  const known = whoIsWhoText(p)
  return (
    <li className="follow-row">
      <Link href={href} prefetch={false} className="shrink-0 rounded-full" tabIndex={-1} aria-hidden="true">
        <Avatar handle={p.handle} src={p.avatar} size={44} />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-center gap-1.5">
              <Link href={href} prefetch={false} className="truncate font-semibold hover:underline">
                {p.displayName ?? `@${p.handle}`}
              </Link>
              {p.identityBadge ? <IdentityBadge /> : null}
              {p.founder ? <FounderBadge plain /> : null}
              {p.automatedBadge ? <OfficialBadge handle={p.handle} /> : null}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
              {p.displayName ? <span className="truncate">@{p.handle}</span> : null}
              <span>{yearsText(p)}</span>
              {p.followsYou ? <span className="follows-you">Follows you</span> : null}
            </p>
          </div>
          <FollowButton handle={p.handle} following={p.viewerFollows} />
        </div>
        {known ? (
          <p className="mt-1 text-[13px] [overflow-wrap:anywhere]">
            <span className="text-muted">At school: </span>
            {known}
          </p>
        ) : null}
        {p.bio ? <p className="follow-row-bio">{p.bio}</p> : null}
        <form action={hidePerson} className="mt-1">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="handle" value={p.handle} />
          <input type="hidden" name="back" value={back} />
          <button type="submit" className="school-person-hide">
            I don’t know this person<span className="sr-only"> (@{p.handle})</span>
          </button>
        </form>
      </div>
    </li>
  )
}

/** One list's people, or what an empty one says. */
export function PeopleRows({ people, list, sets, slug, back }: { people: SchoolPerson[]; list: PeopleList; sets: number[]; slug: string; back: string }) {
  if (!people.length) return <p className="field-hint">{emptyPeopleText(list, sets)}</p>
  return (
    <ul className="follow-list" aria-label={peopleListTitle(list, sets)}>
      {people.map((p) => (
        <SchoolPersonRow key={p.handle} person={p} slug={slug} back={back} />
      ))}
    </ul>
  )
}

/** The notices after a hide or a show, and the way to show everyone you hid again. */
export function HiddenNotices({
  slug,
  back,
  hidden,
  justHid,
  shown,
}: {
  slug: string
  back: string
  hidden: number
  justHid: string | null
  shown: boolean
}) {
  return (
    <>
      {justHid ? (
        <div role="status" className="notice flex flex-wrap items-center justify-between gap-3">
          <span>@{justHid} is hidden from your lists at this school. Nobody is told.</span>
          <form action={unhidePerson}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="handle" value={justHid} />
            <input type="hidden" name="back" value={back} />
            <button type="submit" className="btn btn-secondary btn-sm">
              Undo
            </button>
          </form>
        </div>
      ) : shown ? (
        <p role="status" className="notice">
          They show in your lists here again.
        </p>
      ) : null}
      {hidden > 0 && !justHid ? (
        <form action={unhidePerson} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>
            You hid {hidden === 1 ? '1 person' : `${hidden} people`} from your lists here.
          </span>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="all" value="1" />
          <input type="hidden" name="back" value={back} />
          <button type="submit" className="font-semibold text-accent-strong hover:underline">
            Show {hidden === 1 ? 'them' : 'them all'} again
          </button>
        </form>
      ) : null}
    </>
  )
}

/**
 * Who's here, on a school's page that is yours: each of your lists with its first
 * few people and a link to all of them; or, while you chose Only me, how many
 * there are and the one button that lets your years find you.
 */
export function PeopleHere({
  slug,
  entry,
  counts,
  lists,
  hidden,
  justHid,
  shown,
  found,
}: {
  slug: string
  entry: Pick<SchoolEntry, 'startYear' | 'endYear' | 'leftEarly' | 'setYear' | 'otherSetYear' | 'siteId' | 'findable'>
  /** How many from your set and your years have added it, whoever can see whom. */
  counts: { set: People | null; years: People }
  lists: { list: PeopleList; answer: PeopleAnswer }[]
  hidden: number
  justHid: string | null
  shown: boolean
  found: boolean
}) {
  const back = `/schools/${encodeURIComponent(slug)}`
  // Your sets (the set list shows only when you are in one).
  const sets = listSets(entry)
  const anyone = counts.years !== 0 || (counts.set !== null && counts.set !== 0)
  return (
    <section id="people" className="content-panel flex scroll-mt-24 flex-col gap-4" aria-labelledby="school-people-heading">
      <ScrollToSection id="people" />
      <div>
        <h2 id="school-people-heading" className="section-title">
          Who’s here
        </h2>
        <p className="field-hint mt-1">You and the people here see each other, or neither does.</p>
      </div>
      {found ? (
        <p role="status" className="notice">
          Your years can find you here now, and you see the people from your years who chose the same.
        </p>
      ) : null}

      {entry.findable === 'only_me' ? (
        <div className="flex flex-col gap-3">
          <p className="text-[15px]">
            {anyone
              ? [
                  counts.set !== null && counts.set !== 0 ? `${peopleText(counts.set)} from your ${setsName(sets)}` : null,
                  counts.years !== 0 ? `${peopleText(counts.years)} from around your years` : null,
                ]
                  .filter(Boolean)
                  .join(' and ') + ' added this school.'
              : 'Nobody from your years has added this school yet.'}{' '}
            You chose Only me here, so you see who they are only once you let them see you too.
          </p>
          <form action={letMyYearsFindMe} className="flex flex-col gap-2">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="startYear" value={entry.startYear} />
            <input type="hidden" name="endYear" value={entry.endYear} />
            {entry.leftEarly ? <input type="hidden" name="leftEarly" value="on" /> : null}
            {entry.siteId ? <input type="hidden" name="siteId" value={entry.siteId} /> : null}
            <div>
              <button type="submit" className="btn btn-primary">
                Let my years find me
              </button>
            </div>
            <p className="field-hint">
              Members who were here in any of your years see you once they do the same. You can change this under Your years here.
            </p>
          </form>
        </div>
      ) : (
        <>
          <HiddenNotices slug={slug} back={back} hidden={hidden} justHid={justHid} shown={shown} />
          {lists.map(({ list, answer }) => (
            <div key={list} className="flex flex-col gap-1" id={`people-${list}`}>
              <h3 className="font-semibold">{peopleListTitle(list, sets)}</h3>
              <p className="field-hint">{peopleListHint(list, sets)}</p>
              {'refused' in answer ? (
                <p className="field-hint">{answer.refused === 'busy' ? 'Too many lists were opened in a short time. Wait a minute and reload the page.' : emptyPeopleText(list, sets)}</p>
              ) : (
                <>
                  <PeopleRows people={answer.members} list={list} sets={sets} slug={slug} back={back} />
                  {answer.cursor ? (
                    <Link href={peopleHref(slug, list)} prefetch={false} className="btn btn-secondary btn-block">
                      See all {answer.total ?? ''} {list === 'set' ? `from your ${setsName(sets)}` : list === 'years' ? 'around your years' : 'from other years'}
                    </Link>
                  ) : null}
                </>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  )
}
