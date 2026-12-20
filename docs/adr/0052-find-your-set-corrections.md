# ADR 0052 — Find your set, step 3: members correct the list of schools

**Date:** 19 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0051](0051-find-your-set-people.md)

## Context

Members add the schools on the list themselves (ADR 0050), so names, places and
years will be wrong and some schools will be added twice. The owner asked for no
moderator queue: members correct the list themselves, the way Wikipedia and
OpenStreetMap work, with everything kept and anything undoable. The owner took the
plan's numbers on 18 December 2026: a change needs 1 confirmation or 3 days, and a
merge needs 2 people a side or 7 days. This ADR is step 3 of the plan.

Sign-up is open (ADR 0033), so a stranger can add a school to claim it, then
change it. The rules below keep the damage small and easy to undo.

## Decision

- **Who corrects a school.** Adults who have it on their list, and whose account is
  active. Others can read its history but not change it or answer.
- **What can change.** Each of these is one change:
  - a name: add one (with its years, or as a short form), change its words or
    years, or remove it. A school keeps at least one name that is not a short form.
  - a place: add one, change it, or remove it. A school keeps at least one place,
    and a place a member chose as theirs can be changed but not removed.
  - its details: its kind, the year it opened, and whether it is open, closed (and
    when) or unknown.
  - **This is the same school as…** another school (a merge).
  - **Undo** of an earlier change.
  New text has the checks of ADR 0050 and a short list of blocked words
  (`apps/api/src/schools/blocked-words.ts`), which now applies to adding a school too.
- **When a change goes live.**
  - At once, when no other member could answer it: the member is the only one at
    that school who counts (active, an adult). The page says so before they send it.
  - Otherwise it waits. It goes live when another member says **Yes** and the yeses
    (the member who suggested it counts as one) are more than the noes; or after 3
    days if nobody said **No**.
  - It lapses after 14 days; when what it changes was changed in the meantime; when
    a moderator locks the school; and, for a change to a school that is merged away,
    at the merge. The member who suggested it can withdraw it while it waits.
  - One change at a time waits for each name, each place and the details.
  - Answers count only from members who still count when it is decided.
- **Merging two schools.** A member of one school picks the other.
  - The school with more members keeps its address (the older one on a tie). The
    other's names come along (a name with no years as a short form, "Also called"),
    and so do its places, apart from ones it already has.
  - Members of both schools see the question on **Find your set** and on both
    schools' pages, not as a notification.
  - It goes live when each side has 2 yeses (or all of its members, if it has fewer)
    and more yeses than noes; or after 7 days if nobody on either side said **No**.
    It lapses after 14 days. One merge at a time can wait for a school.
  - The other school is kept, marked as merged, and its address leads to the one it
    joined. Its members move over with their years and choices, marked with where
    they came from. A member who had both keeps their entry at the school that stays.
- **This isn't my school.** After a merge, a member who came from the other school
  can move just themselves back. The other school comes back to the list with its
  own names and places. It needs no answers: it is about them alone.
- **History and Undo.** Every change and what happened to it is on the school's
  **History** page, newest first. Members of the school can **Undo** a live change:
  the undo is a change like any other and follows the same rules. Only the latest
  change to a name, a place or the details can be undone, so an undo never brings
  back something a later change replaced. Undoing a merge moves everyone who came
  from the other school back and takes its names and places away again.
- **Nobody is named.** History and the questions show what changed and how many
  said yes and no, never who suggested or answered. Suggesting or answering tells
  no one that you are at the school. Site moderators see who suggested each change.
- **Moderators are the backstop, not a queue.** **Report this school** sends a
  report to site moderators (community moderators do not see it). On a school's
  pages a site moderator can **Undo now** (live at once, no answers needed) and
  **Lock** or **Unlock** its details. A locked school takes no changes or merges, and
  its waiting changes lapse; members can still add it to their list. Each of these
  is written to the moderation log, with the report closed as handled or dismissed.
- **Limits.** At most 10 changes suggested a day by one member (`schoolChanges`);
  answers use the `action` limit.

## How it works

- **Tables** (migration 0074):
  - `org_changes`: the school, the other school (a merge), what (`name`, `site`,
    `details`, `merge`), which name or place, `before` and `after` as JSON (no
    `before` adds, no `after` removes), the change it undoes, who suggested it (kept
    from members, shown to site moderators only), whether a moderator made it,
    `status` (waiting, live, lapsed, withdrawn, undone), why it lapsed, and when.
  - `org_change_votes`: change, member, which school's side, yes or no.
  - `orgs` gains `locked_at`, `merged_into` and `merged_at`; `org_names` and
    `org_sites` gain `merged_from` and `copy_of` (the copies a merge made);
    `member_orgs` gains `merged_from`; `reports` and `moderation_actions` gain `org_id`.
- **Routes** (behind the flag, signed in, adults only): `GET /v1/schools/:slug/changes`
  (history), `POST /v1/schools/:slug/changes` (suggest), `POST
  /v1/schools/changes/:id/vote`, `POST /v1/schools/changes/:id/withdraw`, `POST
  /v1/schools/changes/:id/undo`, `POST /v1/schools/:slug/merge`, `GET
  /v1/me/schools/questions`, `POST /v1/me/schools/:slug/not-mine`, `POST
  /v1/schools/:slug/report`; for site moderators `POST /v1/schools/:slug/lock`,
  `POST /v1/schools/:slug/unlock` and `POST /v1/schools/changes/:id/undo-now`.
- **The 3, 7 and 14 days** are kept by an hourly job in the process that runs jobs
  (`SchoolChangesWorker`, ADR 0036). An answer decides a change at once.
- **A merged school's page** answers with `mergedInto`, and the web goes there.
  Search and **Is it one of these?** leave merged schools out.
- **Reports** about a school join the moderation queue with the school's name and
  address. The member who reported it is told it was looked at, in the words used
  for a safety concern, so the apps need no new wording.
- **Export** (`heynaija-export/32`) adds `schoolChanges` (the changes you suggested)
  and `schoolAnswers` (your yes and no), and each school on your list says which
  school it came from in a merge.
- **Erasing an account** deletes the member's answers and forgets who suggested
  their changes; the changes stay in the schools' history.

## Costs and limits

- A school with no other member who answers in 3 days takes a change from anyone on
  it. The history keeps the old value, and any member can undo it later.
- A merge that a small school's members miss for 7 days goes through. Each of them
  can say **This isn't my school**, and any member can undo the merge.
- A member who had both schools before a merge loses their entry at the other one
  if the merge is undone. They can add it again.
- Hides ("I don't know this person", ADR 0051) at the other school are copied to the
  school that stays and are not taken back by an undo.
- Questions wait on the member's pages: there is no notification yet. Step 6 adds
  notifications for Find your set.
