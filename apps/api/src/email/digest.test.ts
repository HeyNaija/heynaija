import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type DigestItem, LINES_MAX, linesFor, renderDigest } from './digest.js'

const webUrl = 'https://heynaija.test'
const unsubscribeUrl = `${webUrl}/api/v1/email/unsubscribe/TOKEN`
const render = (items: DigestItem[], total?: number) =>
  renderDigest({ handle: 'ada', items, total, webUrl, unsubscribeUrl })

const item = (over: Partial<DigestItem>): DigestItem => ({ kind: 'like', actor: 'bayo', postId: 'p1', excerpt: null, community: null, ...over })

test('one notification: the subject says what happened and quotes nothing', () => {
  const mail = render([item({ kind: 'reply', excerpt: 'Jollof, obviously', postId: 'r1' })])
  assert.equal(mail.subject, '@bayo replied to your post')
  assert.match(mail.text, /@bayo replied to your post\n {2}“Jollof, obviously”\n {2}https:\/\/heynaija\.test\/p\/r1\n/)
  assert.ok(!mail.subject.includes('Jollof'))
})

test('a reply in a Gist links to the Gist, not to a post page the reader cannot open', () => {
  const mail = render([item({ kind: 'reply', excerpt: 'Jollof, obviously', postId: 'r1', gistId: 'g1' })])
  assert.equal(mail.subject, '@bayo replied in a Gist')
  assert.match(mail.text, /https:\/\/heynaija\.test\/gists\/g1\?reply=r1#post-r1\n/)
  assert.ok(!mail.text.includes('/p/r1'))
})

test('a mention in a Gist reply links to the reply in the Gist and says so', () => {
  const [line] = linesFor([item({ kind: 'mention', postId: 'r1', gistId: 'g1' })], 'https://x')
  assert.equal(line!.href, 'https://x/gists/g1?reply=r1#post-r1')
  assert.equal(line!.headline, '@bayo mentioned you in a Gist')
})

test('a reply nested under another reply links to it as the conversation in focus, the same shape as the web notification target', () => {
  const [line] = linesFor([item({ kind: 'reply', postId: 'r2', gistId: 'g1' })], '')
  assert.equal(line!.href, '/gists/g1?reply=r2#post-r2')
})

test('several notifications: counted in the subject, newest first', () => {
  const mail = render([item({ kind: 'follow', actor: 'chi', postId: null }), item({ kind: 'reply', actor: 'bayo', excerpt: 'hi', postId: 'r1' })])
  assert.equal(mail.subject, '2 new notifications on HeyNaija')
  assert.ok(mail.text.indexOf('@chi followed you') < mail.text.indexOf('@bayo replied'))
  assert.match(mail.text, /@chi followed you\n {2}https:\/\/heynaija\.test\/u\/chi\n/)
})

test('thirty likes of one post are one line that names two people and counts the rest', () => {
  const likes = Array.from({ length: 30 }, (_, i) => item({ actor: `fan${i}`, excerpt: 'my post' }))
  const mail = render(likes)
  assert.equal(mail.subject, '30 new notifications on HeyNaija')
  assert.equal(mail.text.match(/liked your post/g)?.length, 1)
  assert.match(mail.text, /@fan0, @fan1 and 28 others liked your post\n {2}“my post”/)
  assert.ok(!/\.\.\.and/.test(mail.text), 'nothing was left out of the list')
})

test('likes of different posts, reposts and follows each get their own line', () => {
  const mail = render([
    item({ postId: 'p1', actor: 'a' }),
    item({ postId: 'p2', actor: 'b' }),
    item({ kind: 'repost', postId: 'p1', actor: 'c' }),
    item({ kind: 'follow', postId: null, actor: 'd' }),
    item({ kind: 'follow', postId: null, actor: 'e' }),
  ])
  assert.equal(mail.text.match(/liked your post/g)?.length, 2)
  assert.match(mail.text, /@c reposted your post/)
  assert.match(mail.text, /@d and @e followed you\n {2}https:\/\/heynaija\.test\/notifications\n/)
})

test('a long list is cut, and what was left out is counted in notifications', () => {
  const replies = Array.from({ length: 12 }, (_, i) => item({ kind: 'reply', actor: `r${i}`, postId: `p${i}`, excerpt: `reply ${i}` }))
  const mail = render(replies)
  assert.equal(mail.text.match(/replied to your post/g)?.length, LINES_MAX)
  assert.match(mail.text, /\.\.\.and 4 more\. See everything: https:\/\/heynaija\.test\/notifications/)
  assert.match(mail.html, /\.\.\.and 4 more\./)
  // When the caller only had the newest, the rest is still counted.
  assert.match(render(replies.slice(0, 3), 40).text, /\.\.\.and 37 more\./)
})

test('moderator decisions are stated plainly, with no post text and no reason', () => {
  const mail = render([
    item({ kind: 'post_removed', actor: null, postId: 'p1', excerpt: 'buy my coin' }),
    item({ kind: 'post_removed', actor: null, postId: 'p2', excerpt: 'buy my coin again' }),
    item({ kind: 'report_resolved', actor: null, postId: null }),
    item({ kind: 'moderator_granted', actor: null, postId: null, community: 'Lagos' }),
  ])
  assert.match(mail.text, /A moderator removed 2 of your posts/)
  assert.match(mail.text, /A moderator reviewed a report you made/)
  assert.match(mail.text, /You are now a moderator of Lagos/)
  assert.ok(!/buy my coin/.test(mail.text + mail.html), 'a removed post is never quoted')
  const single = render([item({ kind: 'post_removed', actor: null, excerpt: 'buy my coin' })])
  assert.equal(single.subject, 'A moderator removed one of your posts')
  assert.ok(!single.text.includes('buy my coin'))
})

test('with one notification the preview adds to the subject instead of repeating it', () => {
  const single = render([item({ kind: 'follow', postId: null })])
  const preheader = /mso-hide:all">([^<]*?)(?:&nbsp;&zwnj;)+<\/div>/.exec(single.html)?.[1]
  assert.equal(preheader, 'Here is what happened, @ada.')
  assert.notEqual(preheader, single.subject)
})

test('the footer says why, how to choose and how to stop, in both parts', () => {
  const mail = render([item({ kind: 'follow', postId: null })])
  for (const part of [mail.text, mail.html]) {
    assert.match(part, /email notifications are on for @ada on HeyNaija/)
    assert.ok(part.includes(`${webUrl}/settings`))
    assert.ok(part.includes(unsubscribeUrl))
    assert.match(part, /still see your notifications in HeyNaija/)
  }
})

test('what members wrote cannot add markup or links to the HTML', () => {
  const mail = render([item({ kind: 'reply', actor: 'bayo', postId: 'r1', excerpt: '<script>alert(1)</script> & "quotes" <a href="https://evil.test">x</a>' })])
  assert.ok(!mail.html.includes('<script>'))
  assert.ok(!mail.html.includes('<a href="https://evil.test"'))
  assert.match(mail.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;quotes&quot;/)
  // The text part is plain text, so it is left as written.
  assert.match(mail.text, /<script>alert\(1\)<\/script> & "quotes"/)
})

test('a chess challenge says who, what game, and links to the challenge', () => {
  const mail = render([item({ kind: 'chess_challenge', postId: null, challenge: { id: 'c1', phrase: 'a rated Rapid game (10+5)' } })])
  assert.equal(mail.subject, '@bayo challenged you to a rated Rapid game (10+5)')
  assert.match(mail.text, /https:\/\/heynaija\.test\/games\/chess#challenge-c1/)
})

test('Keke’s news: the site moderators are told how the morning went, with a link to /mod', () => {
  const mail = render([item({ kind: 'keke_news', actor: null, postId: null, detail: 'waiting' })])
  assert.equal(mail.subject, 'Keke’s news for today is ready to check. Nothing is posted unless it is approved by 08:00')
  assert.match(mail.text, /https:\/\/heynaija\.test\/mod#keke-news\n/)
  const said = (detail: string) => linesFor([item({ kind: 'keke_news', actor: null, postId: null, detail })], '')[0]!
  // With kekeNewsAutoPost on, a waiting draft goes out at 08:00 unless someone acts.
  assert.equal(said('ready').headline, 'Keke’s news for today is ready. It is posted at 08:00 as Keke wrote it, unless a site moderator changes or skips it')
  assert.match(said('too_few').headline, /^No news from Keke today: fewer than three headlines/)
  assert.match(said('failed').headline, /the model gave no usable answer$/)
  assert.match(said('over_budget').headline, /spending cap$/)
  assert.equal(said('failed').href, '/mod#keke-news')
})

test('a Gist reminder says what happened to the Gist, quotes its title and opens it', () => {
  const gist = { id: 'g1', title: 'How results are counted', scheduledFor: '2027-01-08T18:00:00.000Z' }
  const lineFor = (detail: string) => linesFor([item({ kind: 'gist_reminder', actor: 'inec_explainer', postId: null, detail, gist })], 'https://x')[0]!
  assert.equal(lineFor('started').headline, '@inec_explainer’s Gist has started')
  assert.equal(lineFor('moved').headline, '@inec_explainer moved their Gist to Fri 8 Jan, 7:00 pm (Nigerian time)')
  assert.equal(lineFor('cancelled').headline, '@inec_explainer cancelled their Gist')
  assert.equal(lineFor('missed').headline, '@inec_explainer’s Gist did not take place')
  for (const detail of ['started', 'moved', 'cancelled', 'missed']) {
    assert.equal(lineFor(detail).href, 'https://x/gists/g1')
    assert.equal(lineFor(detail).quote, 'How results are counted')
  }
  // Two reminders about one Gist are two lines, not "2 people…".
  assert.equal(linesFor([item({ kind: 'gist_reminder', detail: 'moved', gist }), item({ kind: 'gist_reminder', detail: 'started', gist })], '').length, 2)
})
