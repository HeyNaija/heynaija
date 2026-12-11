import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMMENTS_MAX, isoDuration, jsonLd, postStructuredData, profileStructuredData, siteStructuredData } from '../lib/structured-data.ts'

const origin = new URL('https://heynaija.ng')
const picture = { src: 'https://media.heynaija.ng/posts/m1', alt: 'The market at dusk', width: 1600, height: 1200, animated: false }
const post = {
  id: '0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e',
  text: 'Evening in Balogun',
  authorHandle: 'ada',
  authorName: 'Ada Obi',
  sensitive: null,
  coverMedia: false,
  images: [],
  video: null,
  gif: null,
  createdAt: '2026-12-01T18:00:00.000Z',
  likeCount: 4,
  replyCount: 2,
  repostCount: 1,
}
const video = {
  posterUrl: 'https://media.heynaija.ng/videos/v1/poster.webp',
  durationMs: 65_000,
  width: 720,
  height: 1280,
  description: '',
  playlists: { all: 'https://media.heynaija.ng/videos/v1/hls/master.m3u8', upTo480: 'x' },
}
const reply = (n, more = {}) => ({ id: `r${n}`, text: `Reply ${n}`, authorHandle: 'bayo', authorName: null, sensitive: null, createdAt: '2026-12-01T19:00:00.000Z', ...more })

test("a post is a SocialMediaPosting with what Google's forum results need: author, date and words", () => {
  const data = postStructuredData(post, origin)
  assert.equal(data['@type'], 'SocialMediaPosting')
  assert.equal(data.url, 'https://heynaija.ng/p/0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e')
  assert.equal(data.datePublished, '2026-12-01T18:00:00.000Z')
  assert.deepEqual(data.author, { '@type': 'Person', name: 'Ada Obi', alternateName: '@ada', url: 'https://heynaija.ng/u/ada' })
  assert.equal(data.text, 'Evening in Balogun')
  assert.equal(data.commentCount, 2)
  assert.deepEqual(
    data.interactionStatistic.map((c) => [c.interactionType, c.userInteractionCount]),
    [['https://schema.org/LikeAction', 4], ['https://schema.org/ShareAction', 1]],
  )
  assert.equal(data.image, undefined)
  assert.equal(data.video, undefined)
})

test("a post's pictures and video are named in full, the video with its frame, length and HLS file", () => {
  const withPictures = postStructuredData({ ...post, images: [picture, { ...picture, src: '/media/posts/m2', animated: true }] }, origin)
  assert.deepEqual(withPictures.image, ['https://media.heynaija.ng/posts/m1/1600.webp', 'https://heynaija.ng/media/posts/m2/still.webp'])
  const withVideo = postStructuredData({ ...post, video }, origin).video
  assert.equal(withVideo['@type'], 'VideoObject')
  assert.equal(withVideo.name, 'Evening in Balogun')
  assert.equal(withVideo.thumbnailUrl, video.posterUrl)
  assert.equal(withVideo.uploadDate, post.createdAt)
  assert.equal(withVideo.duration, 'PT1M5S')
  assert.equal(withVideo.contentUrl, video.playlists.all)
  assert.equal(postStructuredData({ ...post, text: '', video }, origin).video.name, 'Video by Ada Obi')
})

test('a post marked sensitive has no structured data, and media behind a cover is left out', () => {
  for (const sensitive of ['author', 'moderator', 'community']) assert.equal(postStructuredData({ ...post, sensitive, images: [picture] }, origin), null)
  const covered = postStructuredData({ ...post, coverMedia: true, images: [picture], video }, origin)
  assert.equal(covered.image, undefined)
  assert.equal(covered.video, undefined)
  assert.equal(covered.text, 'Evening in Balogun')
})

test('the replies the page shows are listed as comments, without deleted or sensitive ones', () => {
  const replies = [reply(1), reply(2, { deleted: true }), reply(3, { sensitive: 'author' }), ...Array.from({ length: 20 }, (_, i) => reply(10 + i))]
  const { comment } = postStructuredData(post, origin, { replies })
  assert.equal(comment.length, COMMENTS_MAX)
  assert.deepEqual(comment[0], {
    '@type': 'Comment',
    url: 'https://heynaija.ng/p/r1',
    datePublished: '2026-12-01T19:00:00.000Z',
    author: { '@type': 'Person', name: '@bayo', alternateName: '@bayo', url: 'https://heynaija.ng/u/bayo' },
    text: 'Reply 1',
  })
  assert.ok(!comment.some((c) => c.url.endsWith('/r2') || c.url.endsWith('/r3')))
})

test('a quote names the post it shares; a link card names its page; a community post its community', () => {
  const quoting = postStructuredData({ ...post, quote: { id: 'q1', authorHandle: 'bayo', authorName: 'Bayo', text: 'x' } }, origin)
  assert.equal(quoting.sharedContent.url, 'https://heynaija.ng/p/q1')
  const linking = postStructuredData({ ...post, linkPreview: { url: 'https://punchng.com/fuel', title: 'Fuel', description: null, siteName: 'Punch', image: null } }, origin)
  assert.deepEqual(linking.sharedContent, { '@type': 'WebPage', url: 'https://punchng.com/fuel', headline: 'Fuel' })
  const inLagos = postStructuredData({ ...post, community: { slug: 'lagos', name: 'Lagos' } }, origin)
  assert.equal(inLagos.isPartOf.url, 'https://heynaija.ng/c/lagos')
})

test('a profile is a ProfilePage about a Person, with followers and posts', () => {
  const data = profileStructuredData(
    { handle: 'ada', displayName: null, bio: ' Lagos writer ', avatar: '/media/avatars/a1', joinedAt: '2026-10-01T00:00:00.000Z', postCount: 12, followerCount: 30, followingCount: 5 },
    origin,
  )
  assert.equal(data['@type'], 'ProfilePage')
  assert.equal(data.dateCreated, '2026-10-01T00:00:00.000Z')
  assert.equal(data.mainEntity.name, '@ada')
  assert.equal(data.mainEntity.description, 'Lagos writer')
  assert.equal(data.mainEntity.image, 'https://heynaija.ng/media/avatars/a1/256.webp')
  assert.equal(data.mainEntity.interactionStatistic.userInteractionCount, 30)
  assert.deepEqual(data.mainEntity.agentInteractionStatistic.map((c) => c.userInteractionCount), [12, 5])
})

test("the home page names the site, for the name Google shows above its links", () => {
  assert.deepEqual(siteStructuredData(origin), { '@context': 'https://schema.org', '@type': 'WebSite', name: 'HeyNaija', alternateName: 'heynaija.ng', url: 'https://heynaija.ng/' })
})

test("a member's words cannot end the script early", () => {
  const text = jsonLd(postStructuredData({ ...post, text: '</script><script>alert(1)</script>' }, origin))
  assert.ok(!text.includes('<'))
  assert.equal(JSON.parse(text).text, '</script><script>alert(1)</script>')
})

test('durations are ISO 8601', () => {
  assert.equal(isoDuration(400), 'PT1S')
  assert.equal(isoDuration(42_000), 'PT42S')
  assert.equal(isoDuration(60_000), 'PT1M')
  assert.equal(isoDuration(3_725_000), 'PT62M5S')
})
