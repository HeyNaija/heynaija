# Keke's sources

The documents Keke quotes from ([ADR 0032](../../../../../docs/adr/0032-keke-sources.md)). Each
is kept section by section. Keke may post a passage only if it is in the section it names,
word for word, so these files are what members are told the law says. A change here is a
change to that, and needs a person's review like any other.

## `constitution.json`

The Constitution of the Federal Republic of Nigeria 1999, as altered up to June 2023.

- **Made from** the edition printed by the Policy and Legal Advocacy Centre (PLAC), revised
  April 2023, which has the First to Fifth Alterations. The file's `from` is where the PDF
  was taken from, `retrieved` is the date and `sha256` is the PDF's hash.
- **How.** A script read the PDF's text and its colours. The edition prints words an
  amendment deleted in red, struck through, and those were taken out. Titles, headings and
  the edition's amendment notes were kept beside each section's words, not in them. The
  script checked that every letter and digit of the PDF's text is accounted for.
- **Corrected.** The edition has typing slips. Every passage an amendment changed was
  compared with the amending Act, and every passage no amendment changed was compared with
  the 1999 print of the Federal Government Press. Where they differ, the file has the Act's
  or the print's words. There are 132 such corrections: 24 to an amending Act and 108 to the
  1999 print. `constitution.corrections.json` lists each one, with what the edition printed
  and the source. A unit's `corrected` is how many it had.
- **Brought up to date.** The Fifth Alteration (No. 37) Act, 2023 (assent 8 June 2023) came
  after the edition. It replaced section 291, and the file has the new section
  (`replacedBy`).
- **Left out.** The First Schedule (the states and their local government areas). The PDF's
  text loses the order of its tables. `omitted` says so, and so does the contents page.
- **Not yet checked by a person.** `checked` is `null`. The comparisons above were made by
  Claude, with two separate readings of every difference from the 1999 print. Until a person
  has confirmed the corrections, the section pages say the copy is still being checked, and
  `kekeSources` should stay off in production. When someone has, set
  `"checked": { "by": "<name>", "on": "<date>" }`.
- **Known doubts,** for a lawyer: section 243(1) (the edition adds "National Industrial
  Court" where no Act does; the file leaves it out), section 295(1) (the Third Alteration
  names two places for an insertion and the edition has three; the file keeps three), and the
  Third Schedule, paragraph 18(c) (the 1999 print says "Central Bank of Nigeria Decree 1991";
  the file keeps the edition's "Act").

The edition's PDF, the Acts, the 1999 print, the script and its full checklist are large and
are kept with the project's working papers, not in this repository.

## Changing a source

- A new amendment: change the section's `text` to the Act's words, add the Act to `notes` or
  `replacedBy`, and say in the pull request where the Act's text came from.
- Never tidy the wording. Spelling, capitals and punctuation are the document's.
- `apps/api/src/keke/sources.test.ts` holds a few passages that must stay as they are, and
  the trial (`pnpm keke:try --sources`) has a question for each of some thirty sections. If a
  section's words change, change its test and its question.

## Adding a source

A file of the same shape, added to `SOURCES` in `../sources.ts`. The first step's contents
list grows by a line a unit, and every question pays for it, so add what members ask about.
