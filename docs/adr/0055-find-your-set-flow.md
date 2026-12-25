# ADR 0055 — Find your set: found by your school unless you say otherwise, and a shorter flow

**Date:** 22 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0051](0051-find-your-set-people.md), [ADR 0053](0053-circles.md)

## Context

Before launch the owner went through Find your set as a member would, and asked for
three changes:

- **Who can find you here** should start on Anyone from this school.
- Saving should take the member to the school's page, not leave them on the form.
- The rest of the flow should be gone through the same way, and put right.

Going through it on a phone, on the website and in the Android app, showed why people
would stop half way:

- A member who left the choice alone was on **Only me**. They saw counts and no names,
  and were in no circle, so the feature seemed empty.
- The search began with four place boxes. The name box, **Search** and the answer were
  all below the first screen.
- Adding a school asked up to 14 things at once, most of them optional.
- After **Add to my schools** the page stayed two screens down, on the same form.
- The way in was only in the account menu and Settings.
- With 889 schools seeded (ADR 0054), a name search counted every college: "Queens
  College" gave 20 schools and one was Queen's College, and "University of Nsuka" did
  not have the University of Nigeria, Nsukka in its first five.

## Decision

- **The forms start on Anyone from this school.** Adding a school, and a school's page
  when it is not yours yet, start on it, and it is first of the three choices. Each
  choice says who can find you and which circles you join, right above the button.
  - **Only the forms.** The API still reads a request that names no choice as Only me,
    and so does the database, so nothing is ever more open than what was sent.
  - **Schools already added keep their choice.** Nothing in the database changes, and a
    member's form for one of their schools starts on what they chose.
- **Saving lands on the school's page, at the top.** After adding, it opens on what that
  gave you: "You're in the 2009 set", how many are in its circle, and the way in. After
  a change it says "Saved."
- **Your years are a line on the school's page.** They show with who can find you, and
  **Change** opens their own page (`/schools/<slug>/years`), where Remove is too. It
  asks first, on the website as in the apps, and says what goes. Under the line,
  **Add the name you went by** asks for it once anyone can see you.
- **Forms ask for what most people need, and fold the rest.** A folded part has a line
  that says what is in it, and opens by itself when it has something in it.
  - Search: the name and the state. Folded: town, LGA, year and another country.
  - Your years: the two years and who can find you. Folded: left early, another set, a
    second set, and how people there knew you.
  - Add a school: its kind, name and place. Folded: other names, a landmark, and
    whether it is still open.
- **Nothing is typed twice.** Someone who opens a school from "Is it one of these?"
  finds its form filled in with what they typed on Add a school: their years, their sets
  and who can find them, so **Only me** chosen there stays **Only me** here.
- **An answer comes into view.** The results of a search are brought up the screen. A
  list of 20, the most a search brings back, is headed "The first 20 schools" and says
  how to narrow it down.
- **The words that name a school decide a search.** "College", "university" and the other
  words most names share (`COMMON_WORDS`) no longer find a school by themselves when the
  search has any other word. A school's name must hold one of those other words, spelt
  the same or nearly, and the school is ranked by how many of them are in its name, town
  or state: "Kings College Lagos" finds King's College. One that holds less than 0.4 of
  them is left out. A search with only shared words, such as "Federal Government
  College", still compares whole names. "Is it one of these?" (ADR 0050) is unchanged.
- **A way in from Communities.** Find your set and Your circles have a card at the top
  of Communities, for members the flag is on for, and its link in the menu stays lit there.
- **Your circles leads to another school** (added 24 Dec 2026). Every circle comes from a
  school, but Your circles only pointed to Find your set for someone with no circle at
  all. **Add another school**, beside "Circles you're in", opens Find your set at its
  search, on the website and in the apps: someone with a primary, a secondary and a
  university already has the search off the first screen.
- **In the apps**, a circle's choices (Show in my Following feed, Leave this circle) are in
  a menu, so its posts start on the first screen. The post button stands higher when
  Notifications or Profile is the open tab, where the tab bar's curve cut into it. A form
  rests on the keyboard; it stood the tab bar's height above it, on every form in the app.

## Consequences

- More members are found, and circles start with people in them.
- A member who does not read the choice is seen, with their years, by any adult member who
  adds the same school. HeyNaija does not check who went where (ADR 0053), so that can be
  someone who did not go there. The choice is on the form before anything is sent, the
  school's page says who can find you, and **Change** is beside it.
- The privacy page says which choice the form starts on.
- Links to `/schools/<slug>/years` open in the apps from the version that has the screen.
