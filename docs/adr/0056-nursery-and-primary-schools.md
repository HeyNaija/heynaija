# ADR 0056 — Find your set takes nursery and primary schools

**Date:** 22 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0053](0053-circles.md), [ADR 0054](0054-seeding-the-list-of-schools.md)

## Context

The first kinds of school were secondary schools, universities, polytechnics and
colleges of education (ADR 0050), with primary schools for later. Before launch the
owner asked for them now: the people a member lost touch with longest ago are often
from primary school, and that is the point of Find your set.

## Decision

- **One kind, "Nursery and primary school"** (`primary_school`). Many schools are both,
  and members remember them as one school. It is first in the list of kinds; Add a school
  still starts on Secondary school.
- **Only once you have finished there**, as for a secondary school: the people still
  there are children. Find your set stays for adults only (ADR 0050).
- **Everything else is the same**: sets, circles, who can find you, corrections and the
  limits (6 schools each, 3 new ones in 30 days). The class field gives a primary class
  as its example.
- **Search reads the usual short forms**: "Pry", "Nurs" and "LEA" (Local Education
  Authority). The words many of these schools share ("basic", "kindergarten", "local",
  "authority") do not name one by themselves (ADR 0055). "Nur" is left alone, because it
  is also a name.
- **A primary and a secondary school with the same name are two schools.** Adding one
  still asks "Is it one of these?" and shows the other with its kind, since someone may
  have added it as the wrong kind. The details of a school can be changed to the right
  kind (ADR 0052).

## Consequences

- No list of primary schools is imported (ADR 0054), so members add their own at first.
  Since ADR 0057 one can be, from a file kept outside this repository.
- Migration 0079 adds the kind to the check on `orgs`. The release before this one keeps
  working on it, but shows a primary school with no kind on the website.
- The apps have it from 1.3.1. Version 1.3.0, already released, shows such a school as
  "School" and cannot choose the kind when adding one. The website and API go to
  production before 1.3.1, or adding one from the apps is refused.
