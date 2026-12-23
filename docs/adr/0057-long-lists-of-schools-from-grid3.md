# ADR 0057 — Long lists of schools, from GRID3

**Date:** 23 December 2026 · **Status:** Accepted · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0054](0054-seeding-the-list-of-schools.md), [ADR 0055](0055-find-your-set-flow.md), [ADR 0056](0056-nursery-and-primary-schools.md)

## Context

Find your set starts with 889 schools (ADR 0054): universities, polytechnics, colleges of
education and unity schools. Most people went to none of the unity schools, and nursery and
primary schools (ADR 0056) had no list at all, so the first person from each would find
nothing. The owner asked for a list before launch.

GRID3's "Nigeria - Schools" (eHealth Africa and Proxy Logics, 2020) has 107,670 schools,
each with its state, LGA, ward and a point on the map. It is licensed CC BY 4.0: anyone may
use, change and share it, if they credit GRID3 and say what they changed. A longer list of
primary schools exists (UBEC's, 2022), but its site does not say it may be used again, so
nothing here comes from it.

Such a list is over 100 times longer than the others together, and its names are alike.
Before this change, on a copy of the database with a list this long, a search for
"Community Primary School" took 0.8 seconds, and adding any school asked "Is it one of
these?" about schools that only shared "nursery and primary school".

## Decision

- **Two lists are added:** 80,913 nursery and primary schools and 23,658 secondary schools.
  They are in this repository, in gzip (`apps/api/lists/`, 1.7 MB), and `pnpm schools:seed`
  adds them after the shorter lists.
- **GRID3 is credited** on `/licence`, which Find your set links to, and beside the files.
- **What we changed.** `apps/api/lists/make-grid3-lists.mjs` makes both lists from GRID3's
  file, so anyone can check or repeat it:
  - 23 LGA names are written as ours are.
  - The ward stands for the town, without its number ("Obosi 2" is Obosi). A ward that is
    only a number or a direction gives way to the LGA. The number stays where two schools of
    one name would otherwise be in the same place.
  - Lost apostrophes and spaces are put back, common misspellings are corrected, and "Local
    Education Authority" and the like are written LEA, LGEA and UBE.
  - Whether a school is primary or secondary goes by its name, where the name says so.
  - 3,099 entries are left out: 1,761 that are something else or do not say (universities,
    training centres), 942 listed twice, 311 with no name of their own ("Primary School"),
    82 unity schools, which have their own list, and 3 with a word the site refuses.
- **Primary and secondary schools may share a name.** Within a list a name can appear once
  in a town, not once in a state. A school members added becomes the entry only when its
  town is the same too.
- **The import works 1,000 schools at a time**, each batch in one transaction. A run that
  stops can be started again. It takes about 20 seconds and 95 MB of database. It ends by
  tidying the tables (`vacuum (analyze)`), or searches stay slow until Postgres does it by
  itself.
- **A search with only words most names share looks in one place at a time.** With a state
  or a town, it compares the names there. Without one, it answers while at most 2,000
  schools are alike ("Federal Government College") and otherwise asks: "Many schools share
  that name. Choose the state too, or add the word that names yours."
- **A search by town also looks in the LGA and the school's name**, for whole words, because
  a ward is not always what people call the place: Ikorodu is an LGA, and "Community
  Secondary School Omor" says its town itself.
- **Order of the answers.** The best match first, then a name that is exactly the search,
  then the schools most people have added. A school's LGA counts as its place, as its town
  and state do. A search by place alone has secondary, then primary schools last, because
  there are so many.
- **"Is it one of these?" for a primary or secondary school** needs the words that tell it
  apart: both of two, or two of three. Its town, LGA and state are not such words, unless
  its name has nothing else. Schools in the same LGA come first.
- **An imported primary or secondary school is offered only to someone adding that kind.**
  Others were offered across kinds in case someone chose the wrong kind (ADR 0056), and an
  imported school's kind is right.
- **Search reads more short forms**: "LGEA", initials with points ("S.D.A."), and "Nur"
  right before "Primary". "UBE" and "Islamiyya" do not name a school by themselves.

## Consequences

- Many people find their school already there. Members add the rest: GRID3 has fewer private
  schools than there are, and most of its schools come from surveys of about 2009 to 2014,
  so newer ones are missing. That suits people looking for a school they left long ago.
- Spelling mistakes and unfamiliar ward names remain, and members correct them (ADR 0052).
- On a laptop with every list loaded, no search measured took more than 0.11 seconds, and
  "Is it one of these?" at most 0.12.
- A search such as "Primary school" with no state now gets a question, not 20 schools. The
  website and the apps already released show it as the API words it.
- The apps do not credit GRID3 on a screen of their own yet. `/licence` covers them until a
  release adds a link.
- Each school keeps GRID3's number in its seed key (`primary-schools:843109`), so the
  import can run again, and these schools can be told from the others.
