# Keke's sources

The documents Keke quotes from ([ADR 0032](../../../../../docs/adr/0032-keke-sources.md)). Each
is kept section by section. Keke may post a passage only if it is in the section it names,
word for word, so these files are what members are told a law says, or a history says. A
change here is a change to that, and needs a person's review like any other.

Four fields are ours, not the document's:

- `topics`: what a section holds beyond its title. Only the first step reads them, to find
  the section. Members never see them and Keke cannot quote them.
- `contested`: a point in the section that people still dispute. Keke is told to decline a
  question that turns on it. The section's page shows it under "What Keke does not answer".
- `avoid`, in a history only: words of the section that are wrong, or unfair to a person or a
  people. The code takes out every sentence with any of them in it before a model reads the
  section, so Keke cannot quote it or repeat it. The page still shows the whole section. Where
  we can show what is right, the page says so and links to where we read it (`right`, `from`).
- `notes`, in a history only: our notes on the copy, shown on the section's page. In a law
  they are the edition's own notes of what changed it.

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
  the file's own flag should stay off in production. When someone has, set
  `"checked": { "by": "<name>", "on": "<date>" }`.
- **Known doubts,** for a lawyer: section 243(1) (the edition adds "National Industrial
  Court" where no Act does; the file leaves it out), section 295(1) (the Third Alteration
  names two places for an insertion and the edition has three; the file keeps three), and the
  Third Schedule, paragraph 18(c) (the 1999 print says "Central Bank of Nigeria Decree 1991";
  the file keeps the edition's "Act").

- **`contested`** on section 134: whether a President must win 25 per cent of the votes in
  the Federal Capital Territory. The two models read the section in opposite ways in the
  trial, and it was argued in court after the 2023 election.

## `electoral-act-2026.json`

The Electoral Act 2026, Act No. 1 of 2026, signed on 18 February 2026. 213 units: the
156 sections, the transitional provisions, the 55 paragraphs of the First Schedule (the rules
for election petitions) and the Second Schedule's oath.

- **Made from** the Official Gazette, No. 40, Volume 113 of 2 March 2026, which the National
  Assembly publishes as a PDF with real text.
- **How.** A script read each line's text and its place on the page, so side notes became
  the sections' titles and stayed out of their words. It checked that every letter and digit
  of the gazette is accounted for: in a section, in a title, or left out for a reason it
  lists.
- **Compared** word for word with the edition the Policy and Legal Advocacy Centre (PLAC)
  published in December 2026. The words are the same. The only differences are the
  references to other laws that the gazette prints in the margin.
- **Nothing was corrected.** The gazette is the official text, so its own slips stay, such
  as "non- compliance" in section 138.
- **Left out.** Forms TF 001 to TF 008, the voter registration forms in the Third Schedule,
  and the margin's references to other laws.
- **Not yet checked by a person.** `checked` is `null`, so `kekeElectoralAct` stays off in
  production.

## `country-study.json`

The history chapter of *Nigeria: A Country Study*, edited by Helen Chapin Metz for the
Library of Congress (1991). It is a work of the United States government, in the public
domain there. 38 units, one for each heading that has words under it. It stops at about 1990.

- **Made from** the online edition at countrystudies.us, copied page by page. A script kept
  the headings and the paragraphs and nothing else. It checked that every letter and digit
  printed on those pages is accounted for.
- **Compared** paragraph by paragraph with the text of the printed book, from the scan on
  the Internet Archive.
- **Corrected.** 27 slips of the online edition, against the book: words mistyped, hyphens
  lost, and one pointer to a glossary this copy does not have.
- **Put back.** The online edition leaves out four paragraphs under "Independent Nigeria":
  independence on 1 October 1960, the first government and the 1961 vote in the Cameroons.
  They were typed from pages 47 and 48 of the book. Three paragraphs that the online edition
  prints twice are kept once.
- **One conflict.** The book says palm oil exports were worth £21 million a year by 1840.
  The online edition says £1 million. The file keeps the online words, says so in a note,
  and marks the figure `contested`.
- **Left out.** The study's other chapters, its pictures, maps and tables.
- **It has mistakes.** Claude read all 38 sections against other sources on 30 December 2026
  and listed 96 passages in `avoid`. 36 are mistakes with the right fact beside them, each
  read on the page it links to, most of them on Wikipedia. Among them: Awolowo, not Azikiwe,
  came second in 1979, and Murtala Muhammad was 36, not 38, in 1975. The other 60 look wrong,
  are disputed, or insult or accuse somebody. Some of those were not confirmed: leaving a
  sentence out needs less proof than printing a correction. About 9 per cent of the chapter is
  left out this way. Most economic figures were not checked.
- **It is one account.** Americans wrote it, for American officials, in 1991. Its words for
  peoples and events are of its time. Keke says whose account it is in every answer.
- **Not yet checked by a person.** `checked` is `null`, so `kekeHistory` stays off in
  production.

The originals, the scripts and their reports are large and are kept with the project's
working papers, not in this repository.

## Changing a source

- A new amendment: change the section's `text` to the Act's words, add the Act to `notes` or
  `replacedBy`, and say in the pull request where the Act's text came from.
- Never tidy the wording. Spelling, capitals and punctuation are the document's.
- `apps/api/src/keke/sources.test.ts` holds a few passages that must stay as they are, and
  the trial (`pnpm keke:try --sources`) has a question for each of some sixty sections. If a
  section's words change, change its test and its question.

## Adding a source

1. A file of the same shape in this folder, and a section here on how it was made.
2. A line for it in `SOURCES` in `../sources.ts`: a `key` of its own (one letter, so section
   60 of two laws can be told apart), its `kind`, and a flag of its own in
   `apps/api/src/flags/registry.ts`, off in production.
3. Passages in `sources.test.ts`, and questions in `../source-trial-questions.ts`: some it
   answers, some it does not, and some it must decline.
4. For a history: a `speaker`, and `contested` wherever a section touches what people still
   dispute. A name or year in `topics` must be in the section's own words, which the script
   that builds the file checks. Read the whole of it against other sources first, and put what
   is wrong in `avoid`.

The first step's contents list grows by a line a unit, and every question pays for it, so
add what members ask about.
