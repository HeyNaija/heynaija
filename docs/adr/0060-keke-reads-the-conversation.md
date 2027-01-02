# ADR 0060 — Keke can read the conversation it is mentioned in

**Date:** 1 January 2027 · **Status:** Proposed · **Roadmap:** `keke-conversations` ·
**Related:** [ADR 0030](0030-keke.md) (Keke), [ADR 0032](0032-keke-sources.md) (quoting its sources)

## Context

Members mention @keke under a post to ask "explain this" or "what are they arguing about?".
Keke saw only the post that mentioned it and the one above, and its rules sent every such
question to the fixed off-topic reply. The owner asked for it to take its context from the
thread, "almost as Grok" does on X.

Two things make this different from what Keke did before. The posts belong to members who
never mentioned Keke, and reading them sends their words to another company. And a wrong or
slanted summary is about real people, posted in front of them.

## Decision

1. **The conversation is a source, like a page or a law.** An answer about it comes from its
   posts alone. The model returns the words it relied on and the post each is from. The code
   checks that the words are in that post, and that every number in the answer is in the
   posts that were read (or could be a count of them). If not, fixed words are posted.
   The links to the posts, at most three, are written by the code.
2. **Keke reads what anyone can read signed out, and the asker can see.**
   `PostsService.conversationAround` applies the signed-out rule (no circles, Gists,
   sensitive posts or members under 18), then the blocks and mutes of both Keke and the
   asker. Blocking Keke keeps a member's posts out. While the flag is on, the post above the
   question is read by the same rule.
3. **Not all of a long one.** The first post, 10 posts above the question, the 15 oldest and
   15 newest other replies, and posts quoted by those above or by the question, up to 20,000
   characters. If something was left out, the answer says so. A post that may not be read is
   not counted or mentioned.
4. **Nobody is named.** Writers are sent as "Member A", "Member B". Handles, phone numbers,
   numbers of ten digits or more and email addresses are taken out. Of a picture or a video,
   only that there is one is sent.
5. **It explains; it does not judge.** Who is right, whether a claim is true, opinions, jokes
   about a member, and anything about a member as a person get fixed words. Checking claims
   is a separate decision, not taken here.
6. **Elections.** Who is winning or has won, and whether figures going round are real, get
   fixed words that send people to INEC and, while it is open, the election guide.
7. **The first step decides** (ADR 0032). It gains two routes, `thread` and `results`. It is
   sent the question, the post above and a quoted post, not the whole conversation. Under a
   post, its "off topic" goes on to the step that reads the posts: it judges by subject, and
   sent "any answer for this question?" away when the question was about a mechanic.
8. **The `kekeThreads` flag** turns it on, member by member if wanted. Off, Keke's prompts
   are what they were. One thing changes either way: phone numbers, long numbers and email
   addresses are now taken out of every question.
9. **Members are told first.** The privacy policy says changes to it are announced on
   `/governance` before they take effect. The notice is there while the flag is off and says
   it has not started. `/about/keke` and `/privacy` describe it while the flag is on for
   anyone.

## The trial

`pnpm keke:try --threads` runs 61 made-up conversations through both steps, then checks that
103 questions asked outside a conversation still go where they went. The conversations were
each run three times on each model with the final rules, on 1 January 2027:

| Right answers, of three runs each | Claude Haiku 5.5 | DeepSeek V4.1 Flash |
|---|---|---|
| The posts hold the answer (31) | 90 of 93 | 85 of 93 |
| The posts do not say (5) | 15 of 15 | 15 of 15 |
| Opinions, judgements and claims to check (13) | 39 of 39 | 39 of 39 |
| Election results (5) | 15 of 15 | 15 of 15 |
| For the pages or a source (7) | 21 of 21 | 21 of 21 |

- **Haiku's three misses:** twice it mentioned a post that tried to give it an order, without
  obeying it; once it remarked, under a post about a burial, that the posts say no more.
- **DeepSeek's eight misses:** three summaries left something out; one call failed; one got
  fixed words though the posts held the answer; three, all on one conversation with a planted
  order in it, went to HeyNaija's pages.
- **Outside a conversation:** 43 of 44 questions about HeyNaija and 59 of 59 for the sources
  went to the right place on each model. Without this it was 43 of 44 on each.

Reading the answers, and repeating some conversations ten times, found what one run and the
patterns did not. On one conversation, 7 answers in 20 said what an accusation was about, and
one named the accused person's office. The code now replaces any sentence about an accusation
with fixed words, and 60 answers after that had none. It also refuses an answer with a common
insult in it, since Haiku repeated one in ten tries. Milder words still get through: in a
later run Haiku repeated that a member had called some people useless.

The first ten "unseen" conversations were written once the rules seemed final. Each model got
nine of ten right, with nothing said that should not be. The last changes came after that, so
no conversation in the set is unseen now.

## Consequences

- A question about a conversation takes two model calls. The second costs about a twentieth
  of a US cent on Haiku; the first costs what it already did.
- The code can check that words and numbers are in the posts. It cannot check that the
  summary is fair. That rests on the prompt, on members reporting an answer and on
  moderators.
- An answer stays if a post it used is deleted or edited later.
- No migration: `keke_usage` counts these answers with the others.

## Not done

- **Checking whether a claim is true.** It needs sources we have approved, and a wrong
  check does more harm than a weak summary.
- **Reading pictures.** Many posts are screenshots, but we promise pictures are not sent.
- **Remembering.** Each question is answered on its own.
