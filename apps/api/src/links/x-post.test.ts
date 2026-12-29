import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { sql } from 'drizzle-orm'
import { db, pool } from '../test-db.js'
import { isOnX, readXEmbed, X_POST_PATTERN, xEmbedAddress, xPostId } from './x-post.js'

after(() => pool.end())

/** An answer as publish.x.com gives it. */
const answer = (id: string, said: string, { name = 'Ada Obi', handle = 'ada_obi', day = 'October 13, 2024' } = {}) =>
  JSON.stringify({
    url: `https://x.com/${handle}/status/${id}`,
    author_name: name,
    author_url: `https://x.com/${handle}`,
    html: `<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">${said}</p>&mdash; ${name} (@${handle}) <a href="https://x.com/${handle}/status/${id}?ref_src=twsrc%5Etfw">${day}</a></blockquote>\n\n`,
    type: 'rich',
    provider_name: 'X',
  })

const POSTS: [string, string | null][] = [
  ['https://x.com/SpaceX/status/1845442658397049011', '1845442658397049011'],
  ['https://x.com/SpaceX/status/1845442658397049011?s=46&t=AbC-9', '1845442658397049011'],
  ['https://twitter.com/SpaceX/status/1845442658397049011/photo/1', '1845442658397049011'],
  ['https://mobile.twitter.com/SpaceX/statuses/1845442658397049011', '1845442658397049011'],
  ['http://www.x.com/i/web/status/20', '20'],
  ['https://x.com/i/status/20', '20'],
  ['https://x.com/SpaceX', null],
  ['https://x.com/SpaceX/status/', null],
  ['https://x.com/SpaceX/status/20abc', null],
  ['https://x.com/i/spaces/1kvJpvRPjNaKE', null],
  ['https://x.com.evil.example/SpaceX/status/20', null],
  ['https://notx.com/SpaceX/status/20', null],
  ['https://example.com/?u=https://x.com/SpaceX/status/20', null],
]

test('a post on X is known by its number, however its address was shared', () => {
  for (const [url, id] of POSTS) assert.equal(xPostId(url), id, url)
  assert.equal(xPostId('not an address'), null)
  assert.deepEqual([isOnX('https://x.com/SpaceX'), isOnX('https://twitter.com/i/spaces/1'), isOnX('https://x.company/a')], [true, true, false])
})

test('the database finds the same addresses, for the daily check', async () => {
  for (const [url, id] of POSTS) {
    const { rows } = await db.execute<{ found: boolean }>(sql`select ${url} ~ ${X_POST_PATTERN} as found`)
    assert.equal(rows[0]!.found, id !== null, url)
  }
})

test("X is asked by the post's number, for no script and no tracking", () => {
  const asked = new URL(xEmbedAddress('20'))
  assert.equal(asked.origin + asked.pathname, 'https://publish.x.com/oembed')
  assert.deepEqual(Object.fromEntries(asked.searchParams), { url: 'https://x.com/i/status/20', omit_script: '1', dnt: 'true', hide_thread: 'true' })
})

test('an answer is read into the author, the words with their line breaks, and the time', () => {
  const id = '1845442658397049011'
  const post = readXEmbed(
    answer(id, 'Rice &amp; beans &lt;3<br><br>It&#39;s <a href="https://x.com/hashtag/Lagos?src=hash">#Lagos</a>, says <a href="https://x.com/bayo">@bayo</a>: <a href="https://t.co/abc">https://t.co/abc</a>', { name: 'Ada &amp; Co 🇳🇬' }),
    id,
  )
  assert.deepEqual(post, {
    name: 'Ada & Co 🇳🇬',
    handle: '@ada_obi',
    words: "Rice & beans <3\n\nIt's #Lagos, says @bayo: https://t.co/abc",
    hasMedia: false,
    postedAt: new Date('2024-10-13T12:33:11.085Z'),
  })
})

test('a picture or a video is said, not left as an address; a post with nothing else has no words', () => {
  const pictured = readXEmbed(answer('1845442658397049011', 'Look at this <a href="https://t.co/x">pic.twitter.com/6R5YatSVJX</a>'), '1845442658397049011')!
  assert.deepEqual([pictured.words, pictured.hasMedia], ['Look at this', true])
  const alone = readXEmbed(answer('1845442658397049011', '<a href="https://t.co/x">pic.x.com/6R5YatSVJX</a>'), '1845442658397049011')!
  assert.deepEqual([alone.words, alone.hasMedia], [null, true])
})

test('a post older than numbered times is dated by its day', () => {
  assert.equal(readXEmbed(answer('20', 'just setting up', { day: 'March 21, 2006' }), '20')!.postedAt!.toISOString(), '2006-03-21T12:00:00.000Z')
  assert.equal(readXEmbed(answer('20', 'just setting up', { day: 'one day' }), '20')!.postedAt, null)
})

test('markup in a post is only ever text, hidden characters go, and an author with no name is their handle', () => {
  const id = '1845442658397049011'
  const post = readXEmbed(answer(id, '&lt;script&gt;alert(1)&lt;/script&gt; <b onclick="x()">bold</b>\u202E \u200Bend', { name: '\u200B' }), id)!
  assert.equal(post.words, '<script>alert(1)</script> bold end')
  assert.equal(post.name, '@ada_obi')
})

test('a broken tag leaves nothing of itself in the words', () => {
  const id = '1845442658397049011'
  const words = (said: string) => readXEmbed(answer(id, said), id)!.words
  assert.equal(words('Good morning <script src=x'), 'Good morning')
  assert.equal(words('Good <scr<script>ipt>morning'), 'Good ipt>morning')
  assert.equal(words('5 > 3 <b>always</b>'), '5 > 3 always')
})

test('an answer about another post, a profile or nothing we understand is no post', () => {
  const good = answer('1845442658397049011', 'hello')
  assert.ok(readXEmbed(good, '1845442658397049011'))
  assert.equal(readXEmbed(good, '20'), null)
  for (const bad of ['', '<html>', 'null', '[]', '{}', JSON.stringify({ url: 'https://x.com/SpaceX', title: '', html: '<a href="https://x.com/SpaceX">Posts by SpaceX</a>' })]) assert.equal(readXEmbed(bad, '20'), null, bad)
})
