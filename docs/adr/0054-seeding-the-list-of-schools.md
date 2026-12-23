# ADR 0054 — Seeding the list of schools from public lists

**Date:** 21 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0052](0052-find-your-set-corrections.md)

## Context

ADR 0050 made the list of schools one that members add to, and nobody seeded it.
So at launch the list would be empty: the first member from every school would find
"No school matches" and add it, and the first spellings of each school would set the
tone for everyone after them.

The tertiary institutions and the unity schools are already listed by public bodies.
On 21 December 2026 the owner decided to seed those lists before launch, and asked
that more lists, and other kinds of organisation, be easy to add later.

## Decision

- **Four public lists, kept with the API's code** (`apps/api/src/schools/seed/`):
  - universities, from the National Universities Commission (NUC);
  - polytechnics, from the National Board for Technical Education (NBTE);
  - colleges of education, from the National Commission for Colleges of Education (NCCE);
  - the Federal Government Colleges (unity schools), run by the Federal Ministry of Education.

  Each file says where its list comes from and when it was checked. Each school has
  its name, the state and town of its main campus, the year it opened when a source
  says so, short forms ("UNILAG"), and its earlier names with the year each changed.
  LGAs are left empty: search counts a school with no LGA as in every LGA of its state.
  - **A converted school is one school.** A college that became a university is in
    the universities list only, with the college's name as an earlier name. It keeps
    the year the college opened, because search leaves a school out of the years
    before it opened. An earlier name whose year of change no source gives is kept
    as a short form: search finds it, but it is never shown as the name.
  - **Open, or not known.** A school is marked open, unless no source shows it still
    runs (for example a private polytechnic with no website and every approval
    expired): then it is marked as not known, as a member can mark a school they add.
  - **Left out:** a school that has not opened yet, one whose town no source gives,
    and one that rests on a single source.
- **Checked like a member's new school.** Every entry passes the same checks:
  - characters, lengths and blocked words;
  - a real state, and a real LGA if one is given;
  - years from 1900 to this year.

  No name appears twice in one state across the lists, now or before, and no school
  opens after one of its earlier names was in use. A test runs the checks over
  the lists that ship, so a wrong entry fails CI before it reaches a server.
- **A seeded school is like any other.** No member added it, it is marked open, and
  members correct it with the rules of ADR 0052. It is not locked. Site moderators'
  **Undo now** and **Lock** are the backstop, as for any school.
- **Imported by a command.** `pnpm schools:seed` says what it would add and writes
  nothing; `--apply` adds it (`docs/operations.md`).
  - Each seeded school keeps its entry's key in `orgs.seed_key`, such as
    `universities:university-of-ibadan`. Running the command again adds only new
    entries, even after members renamed or merged a seeded school.
  - A school members already added under the same name, in the same state, takes
    the entry's key instead of a second school being added. It keeps everything
    members gave it.
  - A school members added under a close name is reported. The entry is added all
    the same, and members can say they are the same school (ADR 0052).
  - The import never changes or removes a school.
- **Adding a list later.** A new file in the same form, with a list name of its own,
  added to `seed/index.ts`; then the command runs again. Another kind of
  organisation (ADR 0050 names NYSC batches, workplaces and clubs) needs its kind
  added to `ORG_KINDS` first.
- **A list that may not be published** is read from a file outside this repository
  (ADR 0057).
- **When.** On production before `findYourSet` is on for anyone, so the first
  members find the lists there.
- **Addresses.** A school's address leaves its town out when its name already ends
  with the town, or with a part of a town written "Yaba, Lagos":
  "Federal Government College, Enugu" in Enugu is
  `/schools/federal-government-college-enugu`. This holds for schools members add
  too. Addresses already made never change.

## Consequences

- Members find the universities, polytechnics, colleges of education and unity
  schools without adding them. Every other secondary school is still added by members.
- A list ages: new universities and colleges are licensed every year, and some are
  renamed or converted. Bringing a list up to date means editing its file and
  running the command again. A school that closes or is renamed is changed by
  members or moderators; the import does not follow a file's later corrections onto
  a school it already added.
- A seeded school with nobody on it can be renamed at once by the first member who
  adds it (ADR 0052: no other member could answer). History keeps the change, and
  moderators can **Undo now** and **Lock**.
- A mistake in a list reaches every member. The checks catch wrong states,
  characters and years, but not a wrong town or a wrong year that is still a year.
  Each list was gathered from its publisher's own pages (for the unity schools, the
  ministry's last published list, read from an archived copy). Most entries were
  compared with a second source; the newest ones rest on the publisher's list alone.
- The lists say nothing about who went where. They add no members and no counts.
