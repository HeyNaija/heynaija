import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getKekeAbout, type KekeAbout } from '@/lib/api'
import { NAIJA_TODAY } from '@/lib/automated'
import { kekeRoute, PAGE_NAMES } from '@/lib/keke'

export const metadata: Metadata = {
  title: 'Keke, the help bot',
  description: 'Mention @keke with a question about HeyNaija and it answers from HeyNaija’s own pages. What it reads, what is sent and to whom, and its limits.',
}

const link = 'font-semibold text-accent-strong hover:underline'

/** 05:30, from the rule's hour and minute. */
const time = ({ hour, minute }: { hour: number; minute: number }) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

export default function KekePage() {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">How HeyNaija works</p>
        <h1 className="page-title">Keke, the help bot</h1>
        <p className="page-description">
          Keke answers questions about HeyNaija, and questions its guides cover. Write @keke in a post or a reply with your
          question, and it answers in the thread, only from what this page lists below. It also posts a short roundup of the day&rsquo;s
          Nigerian news, written by AI from the outlets&rsquo; headlines. It is an automated account, and it can be wrong.
        </p>
      </header>

      <section className="content-panel" aria-labelledby="keke-asking">
        <h2 id="keke-asking" className="section-title">Asking Keke</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
          <li>Write @keke and your question in a post or a reply. Keke replies under it, usually within a minute. Its reply is public, like every post.</li>
          <li>It answers questions about HeyNaija itself: how it works, its rules, your privacy and what is being built.</li>
          <li>
            It also answers what a guide covers. A guide is a page of facts about something else, each fact from a named
            source. Keke gives no opinion and no prediction, and it never says who anyone should vote for.
          </li>
          <li>
            When the pages do not answer your question, it says so rather than guess. When the question is about neither
            HeyNaija nor a guide&rsquo;s subject, it says that too. Both of those replies are words we wrote, not the model&rsquo;s.
          </li>
          <li>
            Every answer ends with a link to where it came from. That is what counts: where Keke and the page disagree, the
            page is right.
          </li>
          <li>Keke never names anyone in a reply and never links anywhere but HeyNaija.</li>
        </ul>
      </section>

      <Suspense fallback={<PostsSkeleton />}>
        <Details />
      </Suspense>
    </div>
  )
}

/** Who handles a question, from what this server is set up with (ADR 0030). */
function Route({ model }: { model: KekeAbout['models'][number] }) {
  return (
    <li>
      <strong>{model.name}</strong>, made by {model.maker}: a question {kekeRoute(model)}
    </li>
  )
}

async function Details() {
  const keke = await getKekeAbout()
  const first = keke.models.find((m) => m.family === keke.firstChoice)
  const other = keke.models.find((m) => m.family !== keke.firstChoice)
  const history = keke.sources?.some((s) => s.kind === 'history') ?? false
  const conversation = keke.conversation ?? null

  return (
    <>
      {keke.live ? null : (
        <p role="status" className="notice">
          {keke.inUse
            ? 'Keke is answering a few members while it is tried out. This page says how it works.'
            : 'Keke is not answering yet. This page says how it will work when it is.'}
        </p>
      )}

      <section id="pages" className="content-panel" aria-labelledby="keke-pages">
        <h2 id="keke-pages" className="section-title">What it answers from</h2>
        <p className="mt-3 text-sm leading-relaxed text-muted">
          These pages, as anyone can read them without signing in, read again every hour.{' '}
          {conversation
            ? 'It does not use your profile or the rest of the web. For a question about a conversation, it uses the posts in it, as the next part says.'
            : 'Nothing else: not other posts, not your profile, not the rest of the web.'}
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
          {keke.pages.map((path) => (
            <li key={path}>
              <Link href={path} className={link}>{PAGE_NAMES[path] ?? path}</Link>
            </li>
          ))}
        </ul>
      </section>

      {conversation ? (
        <section id="conversation" className="content-panel" aria-labelledby="keke-conversation">
          <h2 id="keke-conversation" className="section-title">The conversation you ask it in</h2>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            Mention Keke under a post and ask it to explain the post, put it in plain English, sum up what people said, or
            say what the sides are. It answers only from the posts in that conversation.
          </p>
          <h3 className="mt-4 text-sm font-semibold">What it reads</h3>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
            <li>The first post, and the {conversation.above} posts directly above your question.</li>
            <li>The {conversation.first} oldest and the {conversation.newest} newest of the other replies. If there are more, its answer says it did not read them all.</li>
            <li>A post that your question, or one of the posts above it, quotes.</li>
          </ul>
          <h3 className="mt-4 text-sm font-semibold">What it never reads</h3>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
            <li>A post that people cannot read without signing in. That leaves out circles, Gists, posts marked sensitive and posts by members under 18.</li>
            <li>A post by someone you blocked, or who blocked you.</li>
            <li>A post by anyone who blocked Keke. To keep your posts out, open <Link href="/u/keke" className={link}>Keke&rsquo;s profile</Link> and block it.</li>
          </ul>
          <h3 className="mt-4 text-sm font-semibold">How it answers</h3>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
            <li>It links to up to three of the posts it used, and it names nobody.</li>
            <li>
              Our code checks the words it relied on. They must be in those posts, word for word. Every number in its
              answer must be there too, unless it counts the posts or the people. If not, nothing the model wrote is posted.
            </li>
            <li>It can still misread what somebody meant, so read the posts themselves.</li>
            <li>It does not say who is right, whether a claim is true, or what it thinks of a member. It is told not to repeat insults or accusations.</li>
            <li>It does not say who is winning or has won an election. Only INEC declares results.</li>
            <li>Its answer stays up if a post it used is deleted later. Report the answer if it should go too.</li>
          </ul>
        </section>
      ) : null}

      {keke.sources?.length ? (
        <section id="sources" className="content-panel" aria-labelledby="keke-sources">
          <h2 id="keke-sources" className="section-title">{history ? 'The law and history, quoted' : 'The law, quoted'}</h2>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            Keke also answers a question about what the law says{history ? ', or about Nigeria’s past' : ''}. It does that only by
            quoting a document we keep section by section:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
            {keke.sources.map((source) => (
              <li key={source.id}>
                <Link href={`/sources/${source.id}`} className={link}>{source.title}</Link>
                {source.speaker ? `, ${source.speaker}` : ''}
                {source.checked ? null : '. This copy is still being checked.'}
              </li>
            ))}
          </ul>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
            <li>
              Such an answer has four parts: a plain answer, the document&rsquo;s own words in quotation marks, the name of
              the section, and a link to the section&rsquo;s page.
            </li>
            <li>
              Our code checks the quoted words. They must be in the section Keke names, word for word. If they are not,
              nothing the model wrote is posted.
            </li>
            <li>The plain answer can still be wrong. The quoted words are what count, so read the section.</li>
            <li>
              Keke gives no opinion and no legal advice, and it does not say who is right in a dispute. Courts decide what a
              law means. For those questions it replies with words we wrote.
            </li>
            {history ? (
              <li>
                A history is one account, not a law. An answer from one starts by saying whose account it is. Keke does not
                say who was to blame, whether something was a genocide, which people came first or who owns a place.
              </li>
            ) : null}
            <li>
              A question about the law{history ? ' or the past' : ''} goes to the model twice: first with a list of section titles, then with the few
              sections it picked.
            </li>
          </ul>
        </section>
      ) : null}

      <section id="sent" className="content-panel" aria-labelledby="keke-sent">
        <h2 id="keke-sent" className="section-title">What is sent, and to whom</h2>
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted">
          <p>
            Keke&rsquo;s answers are written by a language model run by another company. When you mention Keke, the text of
            your post is sent to it with the pages above{keke.sources?.length ? ' or the sections it quotes' : ''}, and, if your post is a reply, the text of the post it answers, so
            the question makes sense. Other members&rsquo; @handles in them are replaced with @someone. Your name, your
            handle, your email, your pictures and anything private are not sent.
          </p>
          {conversation ? (
            <p>
              For a question about the conversation, the text of the other posts listed above is sent too. Each writer is
              &ldquo;Member A&rdquo;, &ldquo;Member B&rdquo; and so on, never their name or handle. Phone numbers, long
              numbers such as an account number, and email addresses are taken out first. A picture or a video is not sent,
              only that there is one.
            </p>
          ) : null}
          {keke.models.length === 0 ? (
            <p>This server has no model set up, so Keke does not answer here and nothing is sent.</p>
          ) : (
            <>
              <ul className="list-disc space-y-2 pl-5">
                {keke.models.map((model) => (
                  <Route key={model.family} model={model} />
                ))}
              </ul>
              {first ? (
                <p>
                  {first.name} answers {keke.trial ? 'most questions' : 'every question'}
                  {other ? `; if it cannot, ${other.name} is asked once instead` : ''}.
                  {keke.trial && other
                    ? ` For now some members’ questions go to ${other.name} first, to compare the two on real questions.`
                    : ''}
                </p>
              ) : null}
            </>
          )}
          <p>
            Keke does not learn from questions: each one is answered on its own. What we keep about each is which model
            answered, how long the question and answer were (in tokens), what it cost and what kind of answer it was; not
            who asked or what. The <Link href="/privacy#processors" className={link}>privacy policy</Link> lists everyone
            who handles your data.
          </p>
        </div>
      </section>

      <section id="limits" className="content-panel" aria-labelledby="keke-limits">
        <h2 id="keke-limits" className="section-title">Limits</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
          <li>
            Keke answers each member at most {keke.perHour} times an hour and {keke.perDay} times a day, and writes at most{' '}
            {keke.perConversation} replies in one conversation. Past that it says nothing.
          </li>
          <li>
            It does not reply where it may not: in a conversation whose author limited who may reply, or to someone who blocked
            it.
          </li>
          <li>
            An answer is at most {keke.answerMax} characters, plus the link to its page
            {keke.sources?.length ? '. An answer that quotes a document is shorter, with a passage of at most 300 characters' : ''}.
          </li>
          <li>We spend at most a fixed amount on Keke each month. If it is reached, Keke stops answering until the next month.</li>
        </ul>
      </section>

      <section id="news" className="content-panel" aria-labelledby="keke-news">
        <h2 id="keke-news" className="section-title">The daily news</h2>
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted">
          {keke.news.live ? null : <p className="notice">The daily news is not running yet. This is how it will work when it is.</p>}
          <p>
            Each morning Keke posts the day&rsquo;s main Nigerian headlines in{' '}
            <Link href={`/c/${NAIJA_TODAY}`} className={link}>Naija Today</Link>, one neutral line each, written by AI.{' '}
            {keke.news.autoPost
              ? 'A person may check them first.'
              : 'A person checks them first.'}{' '}
            Join Naija Today to be told each morning; its bell, or the box in Settings, turns that off.
          </p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              Every hour Keke reads the news feeds of the outlets below and keeps each headline, its link and the short
              description the feed gives, for two days. It never copies an article.
            </li>
            <li>
              At {time(keke.news.rule.draftAt)}, Nigerian time, the model is given the last {keke.news.rule.windowHours}{' '}
              hours&rsquo; headlines. It says which are about the same news and writes one neutral sentence for each, from those
              headlines only. It decides nothing else.
            </li>
            <li>
              The rule, applied by our code: a headline counts if {keke.news.rule.minOutlets} or more different outlets carry it,
              and the {keke.news.rule.maxStories} carried by the most outlets are kept. Fewer than{' '}
              {keke.news.rule.minStories} headlines that count, and there is no post that day.
            </li>
            {keke.news.autoPost ? (
              <li>
                A site moderator may read the draft first, and correct a sentence, remove a headline, approve it or skip the
                day. If nobody approves or skips it by {time(keke.news.rule.publishAt)}, it is posted as Keke wrote it.
              </li>
            ) : (
              <li>
                A site moderator reads the draft and may correct a sentence, remove a headline, approve it or skip the day. Not
                approved by {time(keke.news.rule.publishAt)}, nothing is posted.
              </li>
            )}
            <li>
              At {time(keke.news.rule.publishAt)} Keke posts the day&rsquo;s headlines in Naija Today, and under that post one
              reply per headline: its sentence, the outlets that carried it, and one outlet&rsquo;s link. The post says Keke, an
              AI, wrote it. It then says a site moderator checked it or, if nobody did, that AI can make mistakes. Reply under the
              headline you want to talk about.
            </li>
          </ol>
          {keke.pages.includes('/election') ? (
            <p>
              Until a week after the governorship vote of 6 February 2027, the day&rsquo;s post ends with one fixed line that
              links to the <Link href="/election" className={link}>election guide</Link>. We wrote the line; the model
              does not.
            </p>
          ) : null}
          <p>
            The outlets, named in this order:{' '}
            {keke.news.sources.map((s, i) => (
              <span key={s.site}>
                {i > 0 ? (i === keke.news.sources.length - 1 ? ' and ' : ', ') : ''}
                <a href={s.site} target="_blank" rel="noopener noreferrer" className={link}>{s.name}</a>
              </span>
            ))}
            . The model is sent only their headlines and descriptions: nothing about members.
          </p>
        </div>
      </section>

      <section id="reporting" className="content-panel" aria-labelledby="keke-reporting">
        <h2 id="keke-reporting" className="section-title">When it gets something wrong</h2>
        <p className="mt-3 text-sm leading-relaxed text-muted">
          Keke&rsquo;s replies are ordinary posts. Report one that is wrong or harmful as you would any post, and a moderator
          can remove it. If a page itself is unclear, say so on the ideas board.
        </p>
        <p className="mt-4 text-sm">
          <Link href="/ideas" className={link}>Ideas board</Link>
          <span className="text-muted"> · </span>
          <Link href="/about/discover" className={link}>How Discover works</Link>
          <span className="text-muted"> · </span>
          <Link href="/about" className={link}>About HeyNaija</Link>
        </p>
      </section>
    </>
  )
}
