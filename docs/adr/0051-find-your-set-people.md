# ADR 0051 — Find your set, step 2: the people from your set and your years

**Date:** 19 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0046](0046-followers-and-following-lists.md)

## Context

Step 1 (ADR 0050) let members add their schools and years, and showed only counts.
A count is a dead end: members want to see who from their set is here and follow
them. Step 2 of the plan shows the people, under the rule step 1 promised: you see
people from your school only while they can see you.

Sign-up is open (ADR 0033), so a stranger can claim a school. The lists must not let
anyone look through a school without being seen, and members need a way to say
that someone was never there.

## Decision

- **Seen both ways, or not at all.** Two members at a school see each other only
  when each one's **Who can find you here** lets the other in: **My years** lets in
  members whose years overlap yours, **Anyone from this school** lets in everyone
  who added it, and **Only me** lets in nobody. So anyone who sees you is shown to
  you as well, and nobody can browse a school while staying hidden.
- **Only active adults.** The other member must be active, not deleted, and count
  as an adult (`countsAsAdult`), as for counts. A block either way removes both
  members from each other's lists. Your mutes leave people out of your lists only.
- **Three lists.**
  - **Your 2009 set:** people in the same set as you: by default, who finished the
    same year. A member who left early is in no set, unless they pick the one they
    were in (see **Picking your set** below).
  - **Around your years:** people whose years overlap yours, outside your set (your
    seniors and juniors).
  - **Others from this school:** people whose years do not overlap yours. Only
    possible when both of you chose **Anyone from this school**.
  Each list is newest added first, a page at a time, with how many there are.
- **Only me sees counts, not names.** While you choose **Only me** for a school, its
  page shows how many from your set and your years added it (as in step 1) and a
  **Let my years find me** button, which switches you to **My years**.
- **"I don't know this person."** Under each person. It hides them from your lists
  at that school, and nobody is told. **Undo** and **Show them all again** bring them
  back. A follow from someone you hid there does not mention the school.
- **Reports after 3.** When 3 different members at a school have said they do not
  know the same person there, site moderators get a report (reason "other", no
  reporter) about that person, naming the school's page. It is sent once per person
  and school. They decide as for any report. Who said it is not in the report.
- **A follow says where from** (the plan's decision 3). When the flag is on for the
  member followed, and the two see each other at a school, the follow's
  notification keeps the closest tie: the set, then the years, then the school. The
  notification says "From your 2009 set at …", "From around your years at …" or
  "From …", while the school is still the reader's and the flag is on for them. The
  push and the email say ", from your 2009 set," or ", from your school,".
- **Rate limit.** Reading the lists uses `schoolPeople` (90 a minute, 900 an hour per
  member); hiding and showing use `action`.
- **Who is who** (added 19 December 2026, migration 0075, export format 33). A list
  of usernames means little when you knew someone as "Chi-Chi from SS3B" (the
  owner, 19 December 2026). So each of a member's schools may also hold **the name
  you went by** there (a maiden name or a nickname, 2 to 60 characters) and a
  **class or house** at a secondary school, or a **course or department** elsewhere
  (1 to 60), in `member_orgs.known_as` and `member_orgs.class_or_course`. Both are
  optional and checked like a school's name: letters, numbers and `. , ' & ( ) - /`
  only, no web or email addresses, no blocked words. They show as "At school: Ada
  Nwosu · SS3B" in that school's lists, so only to people who already see the member
  there, and on the member's own Settings. Nowhere else: not on profiles, search or
  notifications. Leaving them out of a save keeps them as they are, so an app that
  does not know them yet never empties them; sending one blank empties it. In a
  merge they move with the member, and fill in what a member who had both schools
  left empty at the one that stays. They are in the data export and erased with the
  account, with the rest of the member's schools.
- **Picking your set** (added 20 December 2026, migration 0077, export format 35).
  The owner, 20 December 2026: someone who left in 2008 was in the same class as
  the 2009 set, and the rule "people who finished the same year" left them out; so
  did repeating a class. So members pick their set.
  - Each of a member's schools may hold a **set** in `member_orgs.set_year`, the
    year that set finished. Null means the year they finished, or no set if they
    left early. A member's set is `coalesce(set_year, end_year unless left_early)`
    (`setYearOf` in `apps/api/src/schools/sets.ts`), and it decides **Your set**,
    the set counts on Your schools and a school's page (a set is listed once 3
    people are in it), a follow's "from your 2009 set", and the set's circle (ADR
    0053).
  - Two members in the same set count as together for **My years**, as overlapping
    years do: someone who left in their first year and someone who joined for the
    last one can be in the same class's set without a year in common.
  - The set must fit the member's years: not before the year they started; within
    2 years of the year they finished (a class repeated or skipped); or, after
    leaving early, from 2 years before the year they left to 6 years after it (as
    from JSS1 to SS3). A secondary school's set must have finished, as the school
    must have for the member. Picking the year you finished keeps null. Otherwise
    the API refuses with `set`.
  - Picking another set counts against the same limit as changing your years
    (`LIMITS.schoolYears`), so nobody can step through a school's sets.
  - Left out of a save, the set stays as it is, so an app that does not know it
    never clears it; null clears it. A kept set that new years no longer fit is
    dropped.
  - It adds no way in that was not there: anyone could already give any year as the
    one they finished. The same guards hold (the limit, "I don't know this person",
    reports, adults only).
  - **Two sets.** The owner, 20 December 2026: someone who repeated a class, or spent
    an extra year (a university spillover), belongs to two sets. So a member may give
    one **other set** at each school, in `member_orgs.other_set_year` (the same
    migration). It must fit their years as any set must, be at most 2 years from
    their set, and differ from it; they need a set to have one, so picking no set
    drops it too. Otherwise the API refuses with `other_set`.
    - A member in two sets is in both: "same set" means one of one member's sets is
      one of the other's (`sameSet`). **Your set** becomes **Your 2009 and 2010
      sets**, one list and one count for both. On a school's page they count in each
      set's number, and once in everyone. A follow's line names the set the two
      share. They are in both sets' circles (ADR 0053).
    - Changing it counts as a change of years, and an app that leaves it out keeps
      it, as for the set.
    - The privacy cost is one more set per school at most, and only one next to
      their own.

## How it works

- **Table** (migration 0073): `org_unknowns` (member, school, other member, when),
  one row per "I don't know this person".
- **Routes** (flag first, then signed in, then adults only; the school must be yours,
  and not **Only me**, or 403 `not_yours` / `only_me`):
  `GET /v1/me/schools/:slug/people?list=set|years|school&limit&cursor`,
  `POST /v1/me/schools/:slug/hidden` (`{ handle }`, 204; 404 `person_not_found` for
  someone you do not see there now), `DELETE /v1/me/schools/:slug/hidden/:handle` and
  `DELETE /v1/me/schools/:slug/hidden` (everyone you hid there).
  `GET /v1/schools/:slug` adds `mine.hidden`, how many you hid there.
- **People** are the same shape as the follow lists (ADR 0046), with `startYear`,
  `endYear` and `leftEarly`. `identityBadge` is always false, as everywhere until
  verification is live.
- **Notifications:** the tie is kept in the follow's `detail` (`set:<org>:<year>`,
  `years:<org>`, `school:<org>`). `GET /v1/notifications` turns it into `school`
  (`slug`, `name`, `tie`, `year`) and returns `detail` as null for follows. The
  apps ignore both and keep saying "followed you".
- **Web:** a **Who's here** section on a school's page (the first 5 of each list),
  `/schools/<slug>/people/<list>` for the rest (never indexed), **See who's here** on
  each of your schools, and the line under a follow notification. All plain forms,
  so they work without JavaScript. The apps open these pages in the browser until
  step 4.
- **Export** (`heynaija-export/31`): `schoolPeopleYouHid` (school, handle, when).
- **Erasing an account** deletes the rows it made and the rows about it.

## Costs and limits

- A member who sees you can still screenshot the list. The rule only makes sure they
  are shown to you too.
- A follow's tie is taken when the follow happens. If the follower later chooses
  **Only me**, the notification still says where they were from.
- Three members of one school can send a report about anyone there. Moderators
  decide; nothing is hidden for others until they do.
- Hiding someone does not stop them seeing you. To be seen by nobody, choose **Only
  me**, or block them.
