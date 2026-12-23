# ADR 0057 — A long list of primary schools, kept outside this repository

**Date:** 23 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0054](0054-seeding-the-list-of-schools.md), [ADR 0055](0055-find-your-set-flow.md), [ADR 0056](0056-nursery-and-primary-schools.md)

## Context

Find your set takes nursery and primary schools (ADR 0056), but none were imported, so
the first person from each would find nothing. The owner asked for a list before launch.

The Universal Basic Education Commission (UBEC) publishes a 2022 list of 132,810 nursery
and primary schools, public and private, each with its state, LGA and town. Two things
make it different from the lists of ADR 0054:

- **Whose it is.** UBEC's site says "All rights reserved" and does not say whether the
  list may be used again. This repository is public, so a copy here would publish it.
- **Its size.** It is 150 times longer than the other lists together, and its names are
  alike: 86 schools are called "LGEA Primary School" and nothing else. Tried on a copy of
  the database, a search for "Community Primary School" took 0.8 seconds, and adding any
  school asked "Is it one of these?" about schools that only shared "nursery and primary
  school".

## Decision

- **The list stays out of this repository** until UBEC agrees to its use. The import reads
  it from a file: `pnpm schools:seed --file <path>`, or `--file -` from standard input, so
  a server needs no copy (`docs/operations.md`). The file has the form of the lists in
  `apps/api/src/schools/seed/`, as JSON or JSON in gzip, and passes the same checks.
  Loading it on production is the owner's decision.
- **Primary schools may share a name.** Within a list a name can appear once in a town,
  not once in a state, and each school needs its LGA. A school members added becomes the
  entry only when its town is the same too.
- **The import works 1,000 schools at a time**, each batch in one transaction. A run that
  stops can be started again. The whole list takes about 20 seconds and 120 MB of
  database. It ends by tidying the tables (`vacuum (analyze)`), or searches stay slow until
  Postgres does it by itself.
- **A search with only words most names share looks in one place at a time.** With a state
  or a town, it compares the names there. Without one, it answers while at most 2,000
  schools are alike ("Federal Government College") and otherwise asks: "Many schools share
  that name. Choose the state too, or add the word that names yours."
- **Order of the answers.** The best match first, then a name that is exactly the search,
  then the schools most people have added. A school's LGA counts as its place, as its town
  and state do. A search by place alone has primary schools last, because there are so many.
- **"Is it one of these?" for a primary school** needs the words that tell it apart: both
  of two, or two of three. Its town, LGA and state are not such words, unless its name has
  nothing else. Schools in the same LGA come first.
- **An imported primary school is offered only to someone adding a primary school.** Others
  were offered across kinds in case someone chose the wrong kind (ADR 0056), and an
  imported school's kind is right.
- **Search reads more short forms**: "LGEA", initials with points ("S.D.A."), and "Nur"
  right before "Primary". "UBE" and "Islamiyya" do not name a school by themselves.

## Consequences

- Most people find their nursery or primary school already there once the list is loaded.
  A school that closed, or changed its name, before 2022 is not on it, and some others are
  missing too. Members add those.
- Names are as the list has them, with capitals, short forms and stray characters put
  right. Spelling mistakes remain, and members correct them (ADR 0052). About 300 entries
  were left out: listed twice, unreadable, or with a word the site refuses.
- On a laptop with the full list, every search measured took less than 0.2 seconds, and
  "Is it one of these?" at most 0.3 (in Lagos, which has the most schools).
- A search such as "Primary school" with no state now gets a question, not 20 schools. The
  website and the apps already released show it as the API words it.
- If the list ever has to come out again, its schools can be told apart by their seed key
  (`primary-schools:…`). Those that nobody has added could be removed; that is not built.
