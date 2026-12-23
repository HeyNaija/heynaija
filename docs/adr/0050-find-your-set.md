# ADR 0050 — Find your set, step 1: a list of schools members add themselves

**Date:** 18 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0020](0020-under-18-accounts-and-adult-labels.md), [ADR 0033](0033-switchable-invite-only-signup.md)

## Context

Nigerians at home and abroad look for the people they were at school with: their
"set" (everyone who finished in the same year) and the seniors and juniors
around them. Old students' associations and class WhatsApp groups show how much
this matters. No service is built around "who was at my school in my years".
The owner asked for it inside HeyNaija on 12 December 2026, with four rules of
their own:

- Members must be able to talk to their set, not only see a count.
- Schools close, merge and move: a school's name and place belong to years.
- Old schools with no website must be easy to add.
- Finding and adding a school starts from where it is and when you were there.

They also asked for no moderator queue: members correct the list themselves, safely.

The plan (`find-your-set-plan.md`, outside the repository) splits the work into
eight steps. The owner took every recommendation in it on 18 December 2026: the
first kinds are secondary schools, universities, polytechnics and colleges of
education; corrections need 1 confirmation or 3 days for a change and 2 people a
side or 7 days for a merge; walls come after steps 1 to 4. This ADR is step 1: the
list of schools, search, adding a school, and your own schools. It decides the
privacy rules every later step keeps.

Sign-up is open (ADR 0033), so anyone can join and claim a school. The rules below
must hold without trusting invites.

## Decision

- **A list members add to.** The public lists of universities, polytechnics,
  colleges of education and unity schools are seeded ([ADR 0054](0054-seeding-the-list-of-schools.md));
  members add every other school. A member searches, and adds the
  school if it is not there, with its kind, name, up to 3 other names, its place
  (country; in Nigeria, state, optional LGA, town; an optional landmark) and
  whether it is still open. They add their own years in the same step.
- **Place and time first.** Search needs a state, a town or a name (in Nigeria),
  then narrows by LGA, a year and the name. A misspelt name still matches
  (Postgres `pg_trgm`), and short forms are written out before matching (SDA,
  GSS, CSS, FGC, "Sec. Sch.", "Govt"). With a year, a school is shown with the
  name and place it had that year, and a school that had closed by then is left out.
- **"Is it one of these?" before a duplicate.** Adding a school whose name is close
  to one in the same state (or country), or that shares a telling word with one in
  the same LGA, first shows those schools. The member opens one and adds their
  years there, or says theirs is a different school, which adds it.
- **History in the tables.** A school's names and places each carry the years they
  were true (`from_year`, `to_year`, unknown allowed), and the school has
  `opened_year`, `operating` (open, closed, unknown) and `closed_year`. Step 1 asks
  only for the name and place of the member's years; editing that history is step 3.
- **You choose who can find you.** Each of your schools has **Who can find you here**:
  Anyone from this school, My years, or Only me. The forms started on Only me until
  [ADR 0055](0055-find-your-set-flow.md); a request that names no choice is still kept
  to Only me. Nobody can see anyone yet:
  the lists of people are step 2, and they will show a member only to those who
  can be shown back (you see people from your years only while they can see you).
  Step 2 is [ADR 0051](0051-find-your-set-people.md).
- **Counts, never names.** A school's page and search results show how many members
  added it, and your schools show how many from your set and around your years.
  A count of 1 or 2 says "a few", never the number. Counts leave out the person
  asking, suspended members and anyone who does not count as an adult. A school's
  page lists a set only once 3 people who finished that year added it (3 people in
  that set, since members can pick their set: ADR 0051).
- **Adults only.** A member under 18, or with no date of birth, cannot add, search or
  read schools, and is never counted (`isAdultFor(…, 'find_your_set')`, which needs
  a declared adult age, and the SQL `countsAsAdult`). `/v1/me` turns the feature off
  for them, so they never see the link.
- **Secondary school means finished.** A secondary school can be added only for
  years that have ended, and so can a nursery or primary school (added on 22 December
  2026: [ADR 0056](0056-nursery-and-primary-schools.md)). A university, polytechnic or college of education can be
  added with a year you expect to finish, up to 7 years ahead.
- **Limits against scanning a school.** At most 6 schools each; at most 3 new
  schools in 30 days; your years at one school can change at most 3 times in 30
  days (adding it counts, and removing and adding again counts again). A stay is
  at most 15 years, from 1900 on.
- **Not on profiles.** Nothing about your schools shows on your profile. The
  `on_profile` column is there for step 7 and is always false until then.
- **Behind a flag.** `findYourSet` (off in production) hides every route (404) and
  page until the apps have the screens (step 4).

## How it works

- **Tables** (migration 0072, which also turns on `pg_trgm`): `orgs` (kind, slug,
  opened, operating, closed, who added it), `org_names` (name, search name, short
  form, years), `org_sites` (country, state, LGA, town, landmark, years) and
  `member_orgs` (member, school, place, years, left early, who can find you, on
  profile). Names are matched on `org_names.search_name`, a GIN trigram index.
  States and LGAs are slugs from `apps/api/src/schools/nigeria-places.ts` (36 states
  and the FCT, 774 LGAs); countries are ISO codes.
- **Routes** (flag first, then signed in, then adults only):
  `GET /v1/schools/places`, `GET /v1/schools/search`, `POST /v1/schools` (409
  `possible_duplicates` with `matches` until `confirmNew`), `GET /v1/schools/:slug`,
  `GET /v1/me/schools`, `PUT /v1/me/schools/:slug` (add or change),
  `DELETE /v1/me/schools/:slug`. Refusals carry a `code` and a sentence for the member.
- **Rate limits:** search uses the `search` limit and changes the `action` limit;
  years changes use `schoolYears` (3 in 30 days per member and school, in Redis).
- **Web:** `/schools` (your schools and the search), `/schools/new` and
  `/schools/<slug>`, a **Schools** section in Settings and a **Find your set** link
  in the account menu, all shown only while the flag is on for the member. The
  sidebar has no room for it: one more row would push Games into More on a
  1280×720 screen.
- **Export** (`heynaija-export/30`): `schools` (your schools, years and choices) and
  `schoolsYouAdded` (the schools, names and places you added).
- **Erasing an account** deletes the member's schools and years, and keeps schools,
  names and places they added for everyone else, with no name on them.

## Costs and limits

- Until step 3, a wrong name or place could be fixed only by adding the school again
  and removing yourself from the wrong one. Step 3 ([ADR 0052](0052-find-your-set-corrections.md))
  lets members change names, places and details.
- The word filter for school names is the same text check as for towns (letters,
  no addresses or links). Step 3 adds a blocked-words list for names, now that
  members can change each other's entries.
- Duplicates in different states are not caught: a school added under the wrong
  state looks new. Step 3's merges fix that.
- A count can still say something: "a few" at a small school in a given year tells
  a member that someone is there. It never says who.
