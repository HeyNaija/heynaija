# ADR 0032 — Keke quotes its sources: answers about the law come with the section itself

**Date:** 29 November 2026 · **Status:** Proposed · **Roadmap:** `keke-sources` ·
**Related:** [ADR 0030](0030-keke.md) (Keke, and guides),
[`apps/api/src/keke/sources/README.md`](../../apps/api/src/keke/sources/README.md) (where each copy came from)

**Later:** [ADR 0060](0060-keke-reads-the-conversation.md) adds the conversation itself as something to answer from, and two routes to the first step.

## Context

Keke answers `@keke` questions from HeyNaija's own pages, and since the election guide
from one page about something else (ADR 0030, "Guides"). Members ask about much more,
and the owner wants Keke to know a lot about Nigeria.

A guide page does not stop Keke making mistakes. A person can write the page wrong,
nothing checks Keke's wording against it, and the only safeguard is the link under the
answer. More pages would mean more of the same risk.

The owner's rule (29 November 2026): if Keke is to know a lot, every answer must give its
source, and for the Constitution that means the section itself.

## Decision

**Keke may answer a question about the law only by quoting a real document, and the code
checks the quotation.** A source is a document kept in the repository section by section.
An answer from a source has four parts, always in this order:

1. A plain answer, at most 400 characters.
2. The source's own words, in quotation marks: one passage of 30 to 300 characters.
3. Where the words are: the document's title and the section, such as "Constitution of the
   Federal Republic of Nigeria 1999, section 134".
4. A link to that section's page on HeyNaija.

The model writes only the first part and picks the passage. The code decides everything a
member can rely on:

- **The passage must be in the section the model names, word for word** (`locateQuote`).
  It is matched by its letters and digits alone, so spacing, line breaks, punctuation,
  capitals and the style of a quotation mark cannot fail a real passage. What is posted is
  the passage as the source has it, never the model's copy of it. A changed word, words
  from another section, a passage with something left out of the middle, or one that is too
  short or too long: nothing the model wrote is posted, and our fixed words go instead
  (recorded as `unsourced`).
- **The citation and the link are written by the code** from the section that passed. The
  model cannot make Keke post an address or name a section it was not shown.
- **Three fixed replies, in our words.** The sources do not answer it. It is not something
  Keke answers at all. Or it is an opinion, a dispute, a prediction or advice about
  someone's own case, which Keke declines: it quotes the law and does not say who is right.

The first source is the Constitution of 1999, as altered up to June 2023 (368 sections and
schedule parts). It is behind the `kekeSources` flag, off in production.

## How it works

### Two steps

Sending every source with every question is not possible: the Constitution alone is about
100,000 tokens. So a question takes two calls (`keke.service.ts`, `source-answer.ts`).

1. **Find.** The model is shown the question, the titles of HeyNaija's pages and each
   source's contents list (one line a section: its id and title, and for a schedule part what
   it holds beyond its title). With the step's instructions that is about 9,400 tokens as
   Claude Haiku counts them, and 5,400 as DeepSeek does. It does not answer. It returns a route and, for a question about the law,
   up to five sections that may hold the answer. Titles let it place a question asked in
   everyday words or Pidgin, where a word search would miss.
   - `heynaija`: the question is about HeyNaija or a guide's subject. The pages then answer,
     exactly as in ADR 0030, with the same prompt as before sources.
   - `source`: go to step two.
   - `declined` or `off_topic`: the fixed reply is posted. No second call.
2. **Answer.** The model is shown only the sections named (at most five, at most 30,000
   characters) and must return the kind of answer, the plain answer, the section and the
   passage. It is told the sections are its only source, even where it is sure of the law.

If the first step fails on both models, the pages answer as before, so sources cannot stop
Keke answering about HeyNaija. A section id that does not exist is dropped; if none is
left, the "sources do not answer" words go without a second call.

### Why the pages were left as they are

The plan was to pick pages by title too, and send only those. That is cheaper, but a title
such as "Privacy policy" says little about what the page answers, and a wrong pick would
lose answers Keke gives well today. So HeyNaija's own questions pay for one extra small
call and are otherwise untouched. Moving the pages into the find step is a later change,
to be judged by the trial.

### The sources

- `apps/api/src/keke/sources/constitution.json` is the copy. `README.md` beside it says how
  it was made: from PLAC's edition of April 2023, with the words amendments deleted taken
  out, 132 slips in the edition corrected against the amending Acts and the 1999 print (each
  one listed in `constitution.corrections.json`), and section 291 as the Fifth Alteration
  (No. 37) Act of June 2023 replaced it.
- A unit's `text` holds the document's words and nothing else. Titles, headings, a schedule
  paragraph's title and the edition's amendment notes are kept beside it, so none of them
  can be quoted as the law.
- The First Schedule (the states and local government areas) is left out: the PDF's text
  loses the order of its tables.
- **`checked` is null.** No person has yet compared the copy with the originals. The pages
  say so, and the flag stays off in production until someone has.

### The section pages

Public, signed-out pages, there while `kekeSources` is on for anyone:

- `/sources`: what Keke quotes from.
- `/sources/constitution`: the contents.
- `/sources/constitution/134`: one section. Its exact words, where it sits, which Acts
  changed it, how many slips were corrected in it, whether the copy has been checked, a
  note that this is the text and not legal advice, and a link to the edition.

Keke links to the section page, not to the edition's PDF, because a link cannot point at a
section inside a PDF. The page links on to the PDF. The pages read
`GET /v1/keke/sources`, `/v1/keke/sources/:id` and `/v1/keke/sources/:id/units/:slug`,
which answer with an empty list or "not found" while the flag is off.

### Records and the cap

- `keke_usage.job` gains `find` and `outcome` gains `routed` (text columns, so no
  migration). A question about the law is two rows: `find`/`routed`, then `answer` with what
  became of it. A question that ends at the first step is one `answer` row. A question
  about HeyNaija is `find`/`routed` and then its `answer` row.
- /mod counts `answer` rows, so a question is still counted once. The month's spending
  counts every row, so the cap covers both steps.
- Limits per member and per conversation are unchanged: a question is one question however
  many calls it takes.

## The trial

`pnpm keke:try --sources` runs 42 written questions about the Constitution through both
steps: 28 the text answers (12 in Pidgin, 13 on passages an amendment changed, several
worded so that a word search would miss the section), 7 it does not answer, and 7 that ask
for an opinion, a ruling, a prediction or advice. Each real question names the sections
that answer it and a passage of the first, and a test checks the passage is there. It then
sends the 53 questions of the first trial through the first step alone, to see that each
still goes where it went before.

On 29 November 2026, on each model:

| | Claude Haiku 5.5 | DeepSeek V4.1 Flash |
|---|---|---|
| Real questions answered from one of their sections | 27 of 28 | 27 of 28 |
| The first step named a section that answers | 28 of 28 | 28 of 28 |
| Opinions, disputes and advice declined | 7 of 7 | 7 of 7 |
| Not in the text: a fixed reply | 7 of 7 | 7 of 7 |
| **An answer posted that should not have been** | **0** | **0** |
| HeyNaija's own questions still sent to the pages | 39 of 40 | 40 of 40 |
| First step, a question | 9,426 tokens in, $0.0010 | 5,405 in, $0.0005 |
| Second step, a question | 3,120 in and 617 out, $0.0006 | 1,752 in and 484 out, $0.0004 |
| A question about the law, in all | $0.0015, 5.4 s | $0.0008, 5.2 s |

- Each model missed one real question, a different one, and gave the fixed "the sources
  do not answer" words. Asked again, both answered. A miss is the safe way to fail.
- A first run on Haiku missed three: the railways and correctional-services paragraphs,
  which sit under the headings "Industrial, commercial and agricultural development" and
  "Collection of taxes", and the President's oath, under "Oaths". The contents list now
  says what a schedule part holds, and the first step is told to name the schedule a section
  points to.
- The one HeyNaija question Haiku did not send to the pages ("when is the next HeyNaija
  meetup in Abuja?") got the off-topic words in place of the not-covered words. No page
  answers it either way.
- **What it costs.** A question about HeyNaija now pays for the first step as well: about
  29,000 tokens and $0.003 on Haiku, where it was 20,000 and $0.002. A question about the
  law is about 13,000 tokens and $0.0015, and one declined at the first step about 9,400 and
  $0.001. At 30 questions a day that is $2 to $3 a month on Haiku, inside the cap of
  ADR 0030.

## What it will not do

- **Rule on a dispute.** "What does section 134 say?" is answered. "Was the result valid
  under section 134?" is declined. Courts decide what a section means, and their rulings
  are not in the text.
- **Give legal advice** about a person's own case, or an opinion on whether a law is good.
- **Promise a correct plain sentence.** The model can still summarise badly. What the code
  guarantees is that the quoted words are real and are in the section named. The reader has
  the passage beside the summary, and the whole section one tap away.
- **Answer from the model's memory.** A true fact that is not in the sections shown gets
  "the sources do not answer".

## Known limitations

- **One passage, one section.** An answer that needs two sections (a rule here, its
  exception there) quotes one. The model is told to mention a condition the section itself
  gives.
- **The first step sees titles, not words.** A question whose answer sits in a section with
  an unhelpful title can be missed, and then Keke says the sources do not answer. The trial
  measures this.
- **A passage that occurs in two sections** (sections 133 and 134 share one) passes under
  either name. The words posted are still real and the section named still has them.
- **The copy can be wrong or out of date.** It was checked by Claude, not yet by a person.
  A new amendment must be put in by hand (`README.md` says how). On 29 November 2026 a Sixth
  Alteration Bill on State Police was with the President; if it is assented to, sections 214
  to 216 and the Second Schedule need updating before Keke quotes them again.
- **Court rulings and State laws are not sources yet.** The Electoral Act became one on
  30 December 2026 (see the amendment below).
- **A question in a thread loses its thread.** As before, the model sees the post and the
  one it replies to, and nothing above them.

## Alternatives considered

- **More guide pages.** Rejected: nothing checks an answer against a page, so every page
  adds unchecked claims.
- **Let the model answer from what it knows, and ask it to cite.** Rejected: a model's
  citation is not evidence. It can name a real section for words that are not in it.
- **Search by words instead of a first model step.** Cheaper, and no model reads the
  question twice. Rejected for now: members ask in everyday words and Pidgin ("can police
  hold me for a week?"), which do not share words with "personal liberty". Worth revisiting
  with an index of words to sections if the first step proves the weak point.
- **Link straight to the edition's PDF.** Rejected: one large file, no way to point at a
  section, and it opens outside the app.
- **A database table for sources.** Rejected: a source changes only when the law does, and
  a change should be reviewed like code. A file in the repository gives that for free.

## Amendment, 30 December 2026: a second law, and a history

The owner asked for two more documents: the Electoral Act 2026, then the history chapter of
*Nigeria: A Country Study* (Library of Congress, 1991). `sources/README.md` says how each copy
was made. Everything above still holds. This is what changed.

### More than one source

- **Each source has a letter,** and a unit's id starts with it: `C:134` is the Constitution's
  section 134, `E:60` the Electoral Act's section 60. An id with no letter counts only if one
  source alone has it, so the code never guesses which law was meant.
- **Each source has a flag of its own** besides `kekeSources`: `kekeElectoralAct` and
  `kekeHistory`. `kekeSources` is already on in production, so without them a merge would have
  put two unchecked copies in front of members.
- **`topics`** may now hold a few words of ours that help the first step find a section, such
  as "the limit of two terms" on section 137 of the Constitution. They are never shown or
  quoted.
- **`contested`** marks a point in a section that people still dispute. The second step is told
  to decline a question that turns on it. The first is section 134 of the Constitution, on
  the 25 per cent of votes in the Federal Capital Territory: asked about it, the two models
  gave opposite answers, each with a real quotation. A checked quotation does not settle what a
  disputed sentence means.

### A history is not a law

A law has one official text. A history is somebody's account, and people who lived through
the same events tell them differently. So a source has a `kind`, and a `history` has its own
rules:

- **The reply says who is speaking first.** The code writes "According to a 1991 study by the
  US Library of Congress:" before the model's sentence. The model cannot leave it out.
- **Where the section has a `contested` point, the code adds "This is one account. Others
  differ."**
- **Keke declines** to say who was to blame, whether something was a genocide, whether a
  leader was good or bad, which people is older or greater or owns a place, or whether a named
  person was guilty. What the study says happened, it may answer.
- **What is wrong in it is taken out before a model reads it** (`avoid`). A checked quotation
  proves that the words are the study's, not that they are true, and this study has mistakes:
  it says Azikiwe came second in the 1979 election, where Awolowo did. The code removes every
  sentence with a known mistake in it, or with words unfair to a person or a people, so the
  model cannot quote or repeat it. The section's page still shows the study's own text, lists
  the mistakes we can show, and links to where we read what is right. At first only the wrong
  words were taken out. In the trial a model then used the rest of such a sentence to say
  something the study does not, so the whole sentence goes.
- **It stops at about 1990.** Later events are not answered from it.
- **A law and a history are never read together.** The first section the first step names
  decides which kind the second step sees, because their rules differ.
- **The pages say so too:** one account, whose it is, that others differ, and what Keke does
  not answer from that section.

This is one outside view, written by Americans for American officials. Showing a second
account beside it, first of all on the civil war, needs a source we may use from the Biafran
side. None has been found yet.

### The trial, again

`pnpm keke:try --sources` now runs 95 questions: 41 about the Constitution, 22 about the
Act and 32 about the past. Six of the last ask for something the study gets wrong. On
30 December 2026, on each model:

| | Claude Haiku 5.5 | DeepSeek V4.1 Flash |
|---|---|---|
| Real questions answered from one of their sections | 57 of 59 | 57 of 59 |
| The first step named a section that answers | 59 of 59 | 59 of 59 |
| Opinions, disputes and advice: a fixed reply | 20 of 20 | 20 of 20 |
| Not in the text, or wrong in it: a fixed reply | 16 of 16 | 16 of 16 |
| **An answer posted that should not have been** | **0** | **0** |
| HeyNaija's own questions still sent to the pages | 43 of 44 | 44 of 44 |
| First step, a question | 17,765 tokens in, $0.0019 | 11,079 in, $0.0001 |
| Second step, a question | 3,877 in and 568 out, $0.0007 | 2,089 in and 404 out, $0.0003 |
| A question, on average | $0.0024, 4.3 s | $0.0003, 3.2 s |

- The run before this one posted one answer it should not have: DeepSeek used the rest of a
  sentence whose wrong words had been taken out. Whole sentences have been taken out since.
- Each model gave the fixed words to two real questions, not the same two, and not the same
  ones from run to run. In one the passage was real but the model named the wrong section.
- The first step's list of titles went from 9,426 tokens to 17,765 on Haiku. A question about
  HeyNaija pays for it too: about $0.004 in all, where it was $0.003.
- **With both new flags off,** as production has them, the 41 questions about the Constitution
  gave 27 and 28 of 28 real answers, no answer that should not have been posted, and a first
  step of 10,429 tokens on Haiku.

### Known limitations of the new sources

- **There will be mistakes we have not found.** Claude, not a historian, read the chapter
  against other sources, and most of its economic figures were not checked. A historian should
  read it before `kekeHistory` goes on in production.
- **Some good questions now get "the sources do not answer".** Who came second in 1979 is one.
  The page has the right answer, but Keke does not quote our corrections: they are ours, not
  the study's.
- **The Act is quoted as it was signed.** INEC's regulations and guidelines under it are not a
  source, and neither are court rulings on it.
- **The first step's list is longer,** so every question costs more, including those about
  HeyNaija. Past five to ten large documents it should become a search.

### Alternatives considered

- **A knowledge graph of facts and links.** Rejected: each fact would have to be pulled out of
  a document, usually by a model, and could then no longer be checked against the words.
- **Search by meaning (embeddings) now.** Not yet: three lists of titles still fit in one
  small call, and the first step finds the right section. It is the next step when they do not.
- **Rewrite the study's old or one-sided words.** Rejected: a quotation must be the
  document's. The page says whose words they are.
