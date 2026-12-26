import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DESCRIPTION_MAX,
  PAGE_CARDS,
  PAGE_COPY,
  PREVIEW_SIZE,
  TITLE_TEXT_MAX,
  communityDescription,
  communityImage,
  communityTitle,
  defaultPreviewImage,
  excerpt,
  linkTitle,
  mayShowMedia,
  pageCardImage,
  postDescription,
  postImage,
  postShareTitle,
  postTitle,
  previewText,
  profileDescription,
  profileImage,
  profileTitle,
} from '../lib/previews.ts'

const picture = { src: '/media/posts/m1', alt: 'The market at dusk', width: 1600, height: 1200, animated: false }
const post = {
  id: '0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e',
  text: 'Evening in Balogun',
  authorHandle: 'ada',
  authorName: 'Ada Obi',
  authorAvatar: null,
  sensitive: null,
  coverMedia: false,
  images: [],
  video: null,
  gif: null,
}
const video = { posterUrl: 'https://media.example/videos/v1/poster.webp', durationMs: 65_000, width: 720, height: 1280, description: '' }
const poll = (closed, votes) => ({ closed, totalVotes: votes.reduce((a, b) => a + b, 0), options: votes.map((voteCount, i) => ({ text: `Option ${i + 1}`, voteCount })) })
const card = { url: 'https://punchng.com/fuel', title: 'Fuel price rises again', description: null, siteName: 'Punch', image: null }

test("a post's title in link previews names its author the way X does", () => {
  assert.equal(postShareTitle(post), 'Ada Obi (@ada) on HeyNaija')
  assert.equal(postShareTitle({ ...post, authorName: null }), '@ada on HeyNaija')
  assert.equal(postShareTitle({ ...post, authorName: '  ' }), '@ada on HeyNaija')
})

test("a post's page title carries its words, cut short, as X's does", () => {
  assert.equal(postTitle(post), 'Ada Obi on HeyNaija: "Evening in Balogun"')
  assert.equal(postTitle({ ...post, authorName: null }), '@ada on HeyNaija: "Evening in Balogun"')
  const long = postTitle({ ...post, text: 'word '.repeat(40) })
  const words = long.slice('Ada Obi on HeyNaija: "'.length, -1)
  assert.ok([...words].length <= TITLE_TEXT_MAX, long)
  assert.ok(words.endsWith('…'), long)
})

test('a post with no words is named by what it carries', () => {
  const none = { ...post, text: '' }
  assert.equal(postTitle({ ...none, images: [picture] }), 'Ada Obi on HeyNaija: Photo')
  assert.equal(postTitle({ ...none, images: [{ ...picture, animated: true }] }), 'Ada Obi on HeyNaija: GIF')
  assert.equal(postTitle({ ...none, images: [picture, picture, picture] }), 'Ada Obi on HeyNaija: 3 photos')
  assert.equal(postTitle({ ...none, video }), 'Ada Obi on HeyNaija: Video (1:05)')
  assert.equal(postTitle({ ...none, gif: { provider: 'giphy', id: 'x' } }), 'Ada Obi on HeyNaija: GIF')
  assert.equal(postTitle({ ...none, poll: poll(true, [7, 5]) }), 'Ada Obi on HeyNaija: Poll · 12 votes · Final results')
  assert.equal(postTitle({ ...none, poll: poll(false, [1]) }), 'Ada Obi on HeyNaija: Poll · 1 vote')
  assert.equal(postTitle({ ...none, linkPreview: card }), 'Ada Obi on HeyNaija: Link to Punch')
  assert.equal(postTitle(none), 'Ada Obi on HeyNaija')
})

test('a post on X is named by who wrote it, never by its words', () => {
  const onX = { url: 'https://x.com/SpaceX/status/20', title: 'SpaceX', description: 'Caught it', siteName: 'X', kind: 'post', highlight: '@SpaceX', image: null }
  assert.equal(linkTitle(onX), 'SpaceX (@SpaceX) on X')
  assert.equal(linkTitle({ ...onX, title: '@SpaceX' }), '@SpaceX on X')
  assert.equal(linkTitle(card), card.title)
  const only = { ...post, text: onX.url, links: [{ start: 0, length: onX.url.length, url: onX.url }], linkPreview: onX }
  assert.equal(postTitle(only), 'Ada Obi on HeyNaija: Post by SpaceX (@SpaceX) on X')
  assert.equal(postDescription(only), 'Post by SpaceX (@SpaceX) on X')
})

test("a link card's own address is left out of the words, as X leaves out its t.co link", () => {
  const text = 'Read this https://punchng.com/fuel please'
  const links = [{ start: 10, length: 24, url: 'https://punchng.com/fuel' }]
  assert.equal(previewText({ text, links, linkPreview: card }), 'Read this please')
  // Another address, or a link written as words, stays.
  assert.equal(previewText({ text, links, linkPreview: { ...card, url: 'https://other.ng' } }), text)
  assert.equal(previewText({ text, links: [{ ...links[0], words: true }], linkPreview: card }), text)
  // A post that is only the address describes its link instead of a bare address.
  const only = { ...post, text: 'https://punchng.com/fuel', links: [{ start: 0, length: 24, url: 'https://punchng.com/fuel' }], linkPreview: card }
  assert.equal(postDescription(only), 'Link to Punch')
})

test("a post's description: its place in the conversation, then its words", () => {
  assert.equal(postDescription(post), 'Evening in Balogun')
  assert.equal(postDescription(post, 'bayo'), 'Replying to @bayo · Evening in Balogun')
  assert.equal(postDescription({ ...post, story: { id: 's', number: 2, updates: 5 } }), 'Update 2 of 5 · Evening in Balogun')
  // The story's first post is the story itself.
  assert.equal(postDescription({ ...post, story: { id: 's', number: 0, updates: 5 } }), 'Evening in Balogun')
  const long = postDescription({ ...post, text: 'a'.repeat(500) })
  assert.ok([...long].length <= DESCRIPTION_MAX)
})

test('a post with no words is described by what it carries, quotes and where it was posted', () => {
  const none = { ...post, text: '' }
  assert.equal(postDescription({ ...none, images: [picture, picture], community: { slug: 'lagos', name: 'Lagos' } }), '2 photos · in Lagos')
  assert.equal(
    postDescription({ ...none, quote: { id: 'q', authorHandle: 'bayo', authorName: null, text: 'x' } }),
    'Quoting @bayo',
  )
  assert.equal(postDescription({ ...none, quote: { unavailable: true } }), 'A post by @ada')
  assert.equal(postDescription(none), 'A post by @ada')
})

test("a post's picture is drawn by /preview/p/, 1200×630, and its address changes with what it shows", () => {
  const image = postImage(post)
  assert.match(image.url, /^\/preview\/p\/0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e\.jpg\?v=[0-9a-z]+$/)
  assert.equal(image.width, PREVIEW_SIZE.width)
  assert.equal(image.height, PREVIEW_SIZE.height)
  assert.equal(image.type, 'image/jpeg')
  assert.equal(postImage(post).url, image.url, 'the same post, the same address')
  assert.notEqual(postImage({ ...post, text: 'Evening in Yaba' }).url, image.url)
  assert.notEqual(postImage({ ...post, poll: poll(false, [1, 2]) }).url, postImage({ ...post, poll: poll(false, [2, 2]) }).url)
  assert.notEqual(postImage(post, 'bayo').url, image.url)
})

test("a picture's words for those who cannot see it come from the post", () => {
  assert.equal(postImage({ ...post, images: [picture] }).alt, 'The market at dusk')
  assert.equal(postImage({ ...post, images: [{ ...picture, alt: '' }] }).alt, 'Photo posted by Ada Obi')
  assert.equal(postImage({ ...post, video: { ...video, description: 'A dance in Yaba' } }).alt, 'A dance in Yaba')
  assert.equal(postImage(post).alt, 'Ada Obi: Evening in Balogun')
  assert.ok([...postImage({ ...post, text: 'b'.repeat(900) }).alt].length <= 300)
})

test('a post marked sensitive never puts its words, pictures or signed addresses in the tags', () => {
  const signed = { ...picture, src: '/api/v1/media/private/1794070800/sig/posts/m1' }
  for (const sensitive of ['author', 'moderator', 'community']) {
    const marked = { ...post, sensitive, images: [signed], video: { ...video, posterUrl: '/api/v1/media/private/1794070800/sig/poster' } }
    assert.equal(mayShowMedia(marked), false)
    assert.equal(postTitle(marked), 'Ada Obi on HeyNaija')
    assert.equal(postDescription(marked, 'bayo'), 'A post by @ada on HeyNaija.')
    assert.deepEqual(postImage(marked), defaultPreviewImage)
    const all = JSON.stringify([postTitle(marked), postDescription(marked), postImage(marked)])
    assert.ok(!all.includes('private'), all)
    assert.ok(!all.includes('Balogun'), all)
  }
})

test('pictures behind a cover stay out of the preview; the words do not', () => {
  const covered = { ...post, coverMedia: true, images: [picture] }
  assert.equal(mayShowMedia(covered), false)
  assert.equal(postDescription(covered), 'Evening in Balogun')
  assert.equal(postImage(covered).alt, 'Ada Obi: Evening in Balogun')
  assert.equal(postTitle({ ...covered, text: '' }), 'Ada Obi on HeyNaija')
})

test('a profile reads like an X profile, with its counts when it has no bio', () => {
  const profile = { handle: 'ada', displayName: 'Ada Obi', bio: '', avatar: null, postCount: 1200, followerCount: 1, followingCount: 3, founderBadge: false, identityBadge: false }
  assert.equal(profileTitle(profile), 'Ada Obi (@ada) on HeyNaija')
  assert.equal(profileTitle({ ...profile, displayName: null }), '@ada on HeyNaija')
  assert.equal(profileDescription(profile), "1,200 posts · 1 follower. Read @ada's posts on HeyNaija.")
  assert.equal(profileDescription({ ...profile, postCount: 0 }), '@ada is a member of HeyNaija.')
  assert.equal(profileDescription({ ...profile, bio: 'Lagos  writer' }), 'Lagos writer')
  assert.match(profileImage(profile).url, /^\/preview\/u\/ada\.jpg\?v=[0-9a-z]+$/)
  assert.notEqual(profileImage({ ...profile, followerCount: 2 }).url, profileImage(profile).url)
})

test('a community names itself and its members', () => {
  const community = { slug: 'lagos', name: 'Lagos', description: 'All things Lagos.', memberCount: 1, photo: null }
  assert.equal(communityTitle(community), 'Lagos community on HeyNaija')
  assert.equal(communityDescription(community), 'All things Lagos. 1 member.')
  assert.equal(communityDescription({ ...community, description: '', memberCount: 2500 }), 'Conversations about Lagos on HeyNaija. 2,500 members.')
  assert.match(communityImage(community).url, /^\/preview\/c\/lagos\.jpg\?v=[0-9a-z]+$/)
})

test("the site's own pages have fixed words and a fixed picture each", () => {
  for (const page of PAGE_CARDS) {
    const copy = PAGE_COPY[page]
    assert.ok(copy.eyebrow && copy.title && copy.line, page)
    const image = pageCardImage(page)
    assert.equal(image.url, `/preview/page/${page}.jpg?v=1`)
    assert.equal(image.alt, `${copy.title}. ${copy.line}`)
    // Product words: members sign in; nothing logs in.
    assert.ok(!/log ?in|users?\b/i.test(`${copy.title} ${copy.line}`), page)
  }
  assert.deepEqual(defaultPreviewImage, pageCardImage('home'))
})

test('text is cut at a word, never through an emoji', () => {
  assert.equal(excerpt('short'), 'short')
  assert.equal(excerpt('one two three four five', 12), 'one two…')
  const cut = excerpt('🇳🇬'.repeat(30), 11)
  assert.ok(!cut.includes('�'))
  assert.equal([...cut].length, 11)
})

test('a moderator’s label leads the description, is in the picture’s words, and changes its address (ADR 0049)', () => {
  const labelled = { ...post, moderatorLabel: { title: 'Unverified result: check INEC’s IReV' } }
  assert.equal(postDescription(labelled), 'Unverified result: check INEC’s IReV · Evening in Balogun')
  assert.equal(postDescription(labelled, 'bayo'), 'Unverified result: check INEC’s IReV · Replying to @bayo · Evening in Balogun')
  assert.equal(postDescription({ ...post, moderatorLabel: null }), 'Evening in Balogun')
  assert.notEqual(postImage(labelled).url, postImage(post).url, 'putting it on or taking it off draws a new picture')
  assert.match(postImage(labelled).alt, /^Unverified result: check INEC’s IReV\. Ada Obi: Evening in Balogun$/)
  // The title stays X's: the label is in the description and on the picture.
  assert.equal(postTitle(labelled), postTitle(post))
  // A post a visitor is not shown the words of says nothing more.
  assert.equal(postDescription({ ...labelled, sensitive: 'author' }), 'A post by @ada on HeyNaija.')
})
