'use server'

import { refresh } from 'next/cache'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  cancelAnswer,
  DELETION_COOKIE,
  DELETION_REAUTHED_PATH,
  DELETION_SCHEDULED_PATH,
  deletionAnswer,
  type Refusal,
  refusalPath,
} from '@/lib/account-deletion'
import { api, FOLLOW_LISTS, type FollowList, type FollowListPage, getFollowList, getSignupAge, getViewer, type PostVideo } from '@/lib/api'
import { announcementWait } from '@/lib/announcements'
import { DATA_COOKIE, DATA_COOKIE_MAX_AGE, dataMode } from '@/lib/low-data'
import { AGE_COOKIE, AGE_COOKIE_VALUE, AGE_REFUSED_COOKIE, INVITE_COOKIE } from '@/lib/invite'
import { forgetEndedSession, reauthUrl, startAuthUrl } from '@/lib/auth/server'
import { bellFlash, blockFlash, deleteFlash, FLASH_COOKIE, pinFlash } from '@/lib/flash'
import { flash } from '@/lib/flash-server'
import { siteOrigin } from '@/lib/previews'
import { preferencesFromForm } from '@/lib/notification-preferences'
import { PUSH_COOKIE } from '@/lib/push'
import { choicesFromForm, welcomePath } from '@/lib/onboarding'
import { isCommunityAddress, newCommunityFromForm } from '@/lib/new-community'
import { featuredFromForm } from '@/lib/featured-communities'
import type { ThreadRow } from '@/lib/thread-state'
import { POLL_OPTIONS_MAX } from '@/lib/polls'
import { POST_MAX } from '@/lib/post-length'
import { ENTRY_MAX } from '@/lib/promise-book'
import { circlePostRefusal } from '@/lib/circles'
import { postTextOf, TEXT_LINKS_REFUSED, textLinksOf } from '@/lib/post-form'
import { isGistReplyAudience, isReplyAudience } from '@/lib/reply-audience'

// The API is the authority on who is signed in and what they may do; these
// functions only relay the visitor's own session cookie to it.

export type ComposeState = {
  error?: string
  postedAt?: number
  postId?: string
  reply?: { parentId: string; row: ThreadRow }
}

export async function createPost(_prev: ComposeState, formData: FormData, refreshPage = true): Promise<ComposeState> {
  const text = postTextOf(formData)
  const replyTo = String(formData.get('replyTo') ?? '') || undefined
  const community = String(formData.get('community') ?? '') || undefined
  // A new post in one of the member's circles (docs/adr/0053), from the circle's page.
  const circle = String(formData.get('circle') ?? '') || undefined
  const quote = String(formData.get('quote') ?? '') || undefined
  // Left out, it is everyone's, or for an update its story's first post's setting.
  const replyAudience = formData.get('replyAudience') ? String(formData.get('replyAudience')) : undefined
  const sensitive = formData.get('sensitive') === '1'
  const storyOf = String(formData.get('storyOf') ?? '') || undefined
  // Notify every member of the community (docs/adr/0029); only its moderators are offered it.
  const announce = formData.get('announce') === '1'
  // Links behind words (the Link button), as the composer wrote them; the API checks them against the text.
  const textLinks = textLinksOf(formData)
  const poll = formData.get('poll') === '1'
    ? {
        multiple: formData.get('pollMultiple') === '1',
        options: formData.getAll('pollOption').map(String).map((option) => option.trim()).filter(Boolean),
        expiresIn: String(formData.get('pollExpiry') ?? '7_days'),
      }
    : undefined
  // Each attached image is an `image` field naming the upload, with its description in `alt-<id>`.
  const images = formData
    .getAll('image')
    .map(String)
    .filter(Boolean)
    .map((id) => ({ id, alt: String(formData.get(`alt-${id}`) ?? '') }))
  // One video, named by its upload, with its description in `videoDescription`.
  const videoId = String(formData.get('video') ?? '')
  const video = videoId ? { id: videoId, description: String(formData.get('videoDescription') ?? '') } : undefined
  // One GIF picked from a provider: `gifProvider` and `gif` (its id there), with its description in `gifDescription`.
  const gifId = String(formData.get('gif') ?? '')
  const gif = gifId ? { provider: String(formData.get('gifProvider') ?? ''), id: gifId, description: String(formData.get('gifDescription') ?? '') } : undefined
  const res = await api('/v1/posts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, replyTo, community, circle, images, video, gif, quote, poll, replyAudience, sensitive, storyOf, announce, textLinks }),
  }).catch(() => null)

  if (!res) return { error: 'Could not post. Check your connection and try again.' }

  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are posting very fast. Wait a minute and try again.' }
  if (res.status === 403) {
    // The session itself can be refused with a 403 too (a suspension, say).
    const body = (await res.json().catch(() => ({}))) as { code?: string }
    const circleRefusal = circlePostRefusal(body.code)
    if (circleRefusal) return { error: circleRefusal }
    if (body.code === 'reply_not_allowed') return { error: 'The author has limited who can reply to this conversation.' }
    if (body.code === 'label_not_allowed') return { error: 'Only people 18 or older can mark a post as sensitive.' }
    if (body.code === 'not_a_moderator') return { error: 'Only this community’s moderators can notify its members. Turn that off to post.' }
    // The video rules, checked again when the video goes on the post.
    if (video && body.code === 'not_eligible') return { error: VIDEO_REFUSALS.not_eligible! }
  }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { code?: string; nextAt?: string }
    const circleRefusal = circlePostRefusal(body.code)
    if (circleRefusal) return { error: circleRefusal }
    if (body.code === 'announcement_too_soon') {
      const wait = announcementWait(body.nextAt, Date.now())
      return { error: `This community has already notified its members today. Turn that off to post now${wait ? `, or try again ${wait}` : ''}.` }
    }
    if (body.code === 'parent_gone') return { error: 'The post you are replying to has been deleted.' }
    if (body.code === 'feature_unavailable') return { error: 'That is not available right now.' }
    if (body.code === 'quote_gone') return { error: 'The post you are quoting is no longer available.' }
    if (body.code === 'text_links_invalid') return { error: TEXT_LINKS_REFUSED }
    if (body.code === 'story_gone') return { error: 'That story is no longer available.' }
    if (body.code === 'not_a_member') return { error: 'Join that community to post in it.' }
    if (body.code === 'community_gone') return { error: 'That community is no longer available.' }
    if (body.code === 'images_not_ready') {
      return { error: 'One of your images is no longer available. Remove it and add it again.' }
    }
    if (body.code === 'video_not_ready') return { error: 'Your video is no longer available. Remove it and add it again.' }
    if (video && body.code === 'too_many_videos') return { error: VIDEO_REFUSALS.too_many_videos! }
    if (video && !text.trim()) return { error: 'Could not post that video. Try again.' }
    if (gif && !text.trim()) return { error: 'Could not post that GIF. Try again.' }
    if (poll) return { error: `Check the poll question and its choices. Use 2 to ${POLL_OPTIONS_MAX} different options.` }
    if (text.trim()) return { error: `That post is too long, or an image description is. The post limit is ${POST_MAX.toLocaleString('en-NG')} characters.` }
    return { error: images.length ? 'Could not post those images. Try again.' : 'Write something first.' }
  }
  if (!res.ok) return { error: 'Could not post. Check your connection and try again.' }

  const result = await res.json() as { id: string }
  if (refreshPage) refresh()
  return { postedAt: Date.now(), postId: result.id }
}

/** Posts a quote post, then opens it, so the member sees it with the post it quotes. */
export async function createQuote(prev: ComposeState, formData: FormData): Promise<ComposeState> {
  const state = await createPost(prev, formData, false)
  if (state.postId) redirect(`/p/${encodeURIComponent(state.postId)}`)
  return state
}

/** Why an edit was refused (docs/adr/0059), by the API's code. */
const EDIT_REFUSALS: Record<string, string> = {
  edit_time_over: 'You can edit a post for 60 minutes after posting it. That time is over, so this change was not saved.',
  edits_used: 'You have used all your edits on this post, so this change was not saved.',
  not_editable: 'This post can’t be edited.',
  post_empty: 'A post needs some words. To remove it, delete it.',
  not_in_circle: 'You are no longer in this circle, so you can’t edit your post there.',
  text_links_invalid: TEXT_LINKS_REFUSED,
}

/** Saves an edit to the member's own post (docs/adr/0059), then opens it. */
export async function editPost(_prev: ComposeState, formData: FormData): Promise<ComposeState> {
  const id = String(formData.get('editId') ?? '')
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/text`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: postTextOf(formData), textLinks: textLinksOf(formData) }),
  }).catch(() => null)
  if (!res) return { error: 'Could not save your change. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are posting very fast. Wait a minute and try again.' }
  if (res.status === 404) return { error: 'This post can’t be edited any more.' }
  if (res.status === 400 || res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { code?: string }
    return { error: EDIT_REFUSALS[body.code ?? ''] ?? `That post is too long. The limit is ${POST_MAX.toLocaleString('en-NG')} characters.` }
  }
  if (!res.ok) return { error: 'Could not save your change. Try again in a moment.' }
  await flash('post_edited')
  // Every list the member goes back to shows the new words, not a kept copy of the old ones.
  refresh()
  redirect(`/p/${encodeURIComponent(id)}`)
}

/** `upTo` is the newest notification the member has seen. */
export async function markNotificationsRead(upTo: string): Promise<void> {
  await api('/v1/notifications/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ upTo }),
  })
}

export async function deletePost(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const res = await api(`/v1/posts/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (res.status === 401) redirect('/login')
  await flash(deleteFlash(res.status))
  refresh()
}

/** A reply in a Gist is liked through the Gist, which decides who may see it. */
const likePath = (id: string, gistId?: string) =>
  gistId
    ? `/v1/gists/${encodeURIComponent(gistId)}/replies/${encodeURIComponent(id)}/like`
    : `/v1/posts/${encodeURIComponent(id)}/like`

/** `on` is the state the member wants, so a double submit cannot flip it back. */
export async function setLike(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(likePath(id, String(formData.get('gist') ?? '') || undefined), { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/**
 * The same as setLike, for the like button when JavaScript runs: it already shows
 * the change, so the page is not re-rendered. On a long feed that re-render would
 * resend every post the reader has loaded.
 */
export async function toggleLike(id: string, on: boolean, gistId?: string): Promise<{ ok: boolean }> {
  if (typeof id !== 'string' || id.length > 64 || (gistId !== undefined && (typeof gistId !== 'string' || gistId.length > 64))) return { ok: false }
  const res = await api(likePath(id, gistId), { method: on ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  return { ok: res.ok }
}

/** The no-JavaScript repost form. `on` is the state the member wants, as for likes. */
export async function setRepost(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/repost`, { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** The repost control when JavaScript runs: it already shows the change, as toggleLike does. */
export async function toggleRepost(id: string, on: boolean): Promise<{ ok: boolean }> {
  if (typeof id !== 'string' || id.length > 64) return { ok: false }
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/repost`, { method: on ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  return { ok: res.ok }
}

export async function setBookmark(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/bookmark`, { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** Follows a story, to be told about each new update, or stops (docs/adr/0024). */
export async function setStoryFollow(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/story-follow`, { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** Pins one of your own posts to the top of your profile, or unpins it. */
export async function setProfilePin(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/pin`, { method })
  if (res.status === 401) redirect('/login')
  await flash(pinFlash('profile', method === 'PUT', res.status))
  refresh()
}

/** Pins a post to the top of its community, or unpins it. The API checks the visitor moderates it. */
export async function setCommunityPin(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/community-pin`, { method })
  if (res.status === 401) redirect('/login')
  await flash(pinFlash('community', method === 'PUT', res.status))
  refresh()
}

export async function setReplyAudience(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const audience = String(formData.get('audience') ?? '')
  if (!isReplyAudience(audience)) return
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/reply-audience`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audience }),
  })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** The author marks their own post sensitive (on=1, ADR 0020), or takes their own mark off. */
export async function setSensitive(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/sensitive`, { method: formData.get('on') === '1' ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** A community's moderators mark the whole community sensitive (on=1) or take the mark off (ADR 0020). */
export async function setCommunitySensitive(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const res = await api(`/v1/communities/${encodeURIComponent(slug)}/sensitive`, { method: formData.get('on') === '1' ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** A member turns a community's announcements on (on=1) or off for themselves (docs/adr/0029). */
export async function setCommunityAnnouncements(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const res = await api(`/v1/communities/${encodeURIComponent(slug)}/announcements`, { method: formData.get('on') === '1' ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** The host hides a reply in their Gist (on=1) or shows it again. */
export async function hideGistReply(formData: FormData): Promise<void> {
  const gist = String(formData.get('gist') ?? '')
  const id = String(formData.get('id') ?? '')
  const res = await api(`/v1/gists/${encodeURIComponent(gist)}/replies/${encodeURIComponent(id)}/hide`, {
    method: formData.get('on') === '1' ? 'PUT' : 'DELETE',
  })
  if (res.status === 401) redirect('/login')
  refresh()
}

export async function setGistReplyAudience(formData: FormData): Promise<void> {
  const gist = String(formData.get('gist') ?? '')
  const audience = String(formData.get('audience') ?? '')
  if (!isGistReplyAudience(audience)) return
  const res = await api(`/v1/gists/${encodeURIComponent(gist)}/replies/audience`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audience }),
  })
  if (res.status === 401) redirect('/login')
  refresh()
}

export type PollVoteState = { error?: string; done?: boolean }

export async function castPollVote(_previous: PollVoteState, formData: FormData): Promise<PollVoteState> {
  const id = String(formData.get('id') ?? '')
  const optionIds = formData.getAll('option').map(String)
  const res = await api(`/v1/posts/${encodeURIComponent(id)}/poll/vote`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ optionIds }),
  }).catch(() => null)
  if (!res) return { error: 'Could not record your vote. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are voting very fast. Wait a moment and try again.' }
  if (res.status === 404) return { error: 'This poll is no longer available.' }
  if (res.status === 400) {
    const body = await res.json().catch(() => ({})) as { code?: string }
    if (body.code === 'poll_closed') return { error: 'This poll has ended.' }
    if (body.code === 'poll_already_voted') return { error: 'Your vote has already been recorded.' }
    return { error: 'Choose a valid poll option and try again.' }
  }
  if (!res.ok) return { error: 'Could not record your vote. Try again in a moment.' }
  refresh()
  return { done: true }
}

export async function setMembership(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/communities/${encodeURIComponent(slug)}/membership`, { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** PUT or DELETE a simple on/off relationship with another member. */
async function setRelation(formData: FormData, relation: 'block' | 'mute'): Promise<void> {
  const handle = String(formData.get('handle') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/members/${encodeURIComponent(handle)}/${relation}`, { method })
  if (res.status === 401) redirect('/login')
  const said = blockFlash(relation, method === 'PUT', res.status)
  if (said) await flash(said)
  refresh()
}

/** The bell on a profile (docs/adr/0047): told about each new post of someone you follow. */
export async function setBell(formData: FormData): Promise<void> {
  const handle = String(formData.get('handle') ?? '')
  const on = formData.get('on') === '1'
  const res = await api(`/v1/members/${encodeURIComponent(handle)}/bell`, { method: on ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  await flash(bellFlash(on, res.status))
  refresh()
}

export async function setBlock(formData: FormData): Promise<void> {
  return setRelation(formData, 'block')
}

export async function setMute(formData: FormData): Promise<void> {
  return setRelation(formData, 'mute')
}

export type FormState = { error?: string; done?: boolean }

export async function updateProfile(_prev: FormState, formData: FormData): Promise<FormState> {
  const res = await api('/v1/me/profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      displayName: String(formData.get('displayName') ?? ''),
      bio: String(formData.get('bio') ?? ''),
    }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You have changed your profile a lot. Try again in an hour.' }
  if (res.status === 400) return { error: 'Keep your name to 50 characters and your bio to 160.' }
  if (!res.ok) return { error: 'Could not save. Try again in a moment.' }
  refresh()
  return { done: true }
}

/** Saves every box in the Settings form at once: ticked kinds on, the rest off. */
export async function updateNotificationPreferences(_prev: FormState, formData: FormData): Promise<FormState> {
  const res = await api('/v1/notifications/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(preferencesFromForm(formData)),
  }).catch(() => null)
  if (!res) return { error: 'Could not save. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are changing settings very fast. Wait a minute and try again.' }
  if (!res.ok) return { error: 'Could not save. Try again in a moment.' }
  refresh()
  return { done: true }
}

/**
 * The member's choices about posts marked sensitive (ADR 0020). `markPosts` is sent
 * only when the form offered it, so a form without it leaves it as it is.
 */
export async function updateSensitiveSettings(_prev: FormState, formData: FormData): Promise<FormState> {
  const res = await api('/v1/me/sensitive', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      showMedia: formData.get('showMedia') === 'on',
      ...(formData.get('markPostsOffered') === '1' ? { markPosts: formData.get('markPosts') === 'on' } : {}),
    }),
  }).catch(() => null)
  if (!res) return { error: 'Could not save. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are changing settings very fast. Wait a minute and try again.' }
  if (!res.ok) return { error: 'Could not save. Try again in a moment.' }
  refresh()
  return { done: true }
}

/**
 * Whether other members see your games on your profile (docs/adr/0028): the box in Settings and on
 * the Chess page (`show` is "on" when ticked), and Show them on your own profile.
 */
export async function updateGamesOnProfile(_prev: FormState, formData: FormData): Promise<FormState> {
  const res = await api('/v1/games/on-profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ show: formData.get('show') === 'on' }),
  }).catch(() => null)
  if (!res) return { error: 'Could not save. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are changing settings very fast. Wait a minute and try again.' }
  if (!res.ok) return { error: 'Could not save. Try again in a moment.' }
  refresh()
  return { done: true }
}

// --- Push notifications: the browser subscribes with its push service, then tells the API. ---

/** What `PushSubscription.toJSON()` gives, which is what the API takes. */
export type PushSubscriptionJson = { endpoint: string; keys: { p256dh: string; auth: string } }

export async function subscribeToPush(subscription: PushSubscriptionJson): Promise<{ error?: string }> {
  const res = await api('/v1/push/subscriptions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(subscription),
  }).catch(() => null)
  if (!res) return { error: 'Could not turn on push notifications. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are changing settings very fast. Wait a minute and try again.' }
  if (res.status === 400) return { error: 'HeyNaija cannot send push notifications to this browser.' }
  if (!res.ok) return { error: 'Could not turn on push notifications. Try again in a moment.' }
  const { id } = (await res.json()) as { id: string }
  // Read by /logout, which stops this browser's pushes when its member signs out.
  ;(await cookies()).set(PUSH_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 400 * 24 * 60 * 60,
  })
  return {}
}

export async function unsubscribeFromPush(endpoint: string): Promise<{ error?: string }> {
  const res = await api('/v1/push/subscriptions/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  }).catch(() => null)
  if (!res) return { error: 'Could not turn off push notifications. Check your connection and try again.' }
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You are changing settings very fast. Wait a minute and try again.' }
  // 400: not a push service's address, so nothing was ever sent to it.
  if (!res.ok && res.status !== 400) return { error: 'Could not turn off push notifications. Try again in a moment.' }
  ;(await cookies()).delete(PUSH_COOKIE)
  return {}
}

/**
 * Whether the signed-in member's notifications are pushed to the browser with
 * this address. If another member's are, the API stops them. Treated as "no"
 * when the API cannot be asked.
 */
export async function checkPushSubscription(endpoint: string): Promise<{ subscribed: boolean }> {
  const res = await api('/v1/push/subscriptions/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  }).catch(() => null)
  if (!res?.ok) return { subscribed: false }
  return res.json()
}

// --- Profile photo: the browser uploads straight to storage between these two calls. ---

export type UploadTicket = { mediaId: string; uploadUrl: string } | { error: string }

/**
 * Step 1 of a square photo (a profile or community photo): the upload ticket, or
 * what to tell the member. `forbidden` is said on a 403, for the community's.
 */
async function startSquarePhoto(path: string, contentType: string, bytes: number, say: { tooMany: string; forbidden?: string }): Promise<UploadTicket> {
  const res = await api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contentType, bytes }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 403 && say.forbidden) return { error: say.forbidden }
  if (res.status === 429) return { error: say.tooMany }
  if (res.status === 400) return { error: 'Choose a JPEG, PNG or WebP image under 5 MB.' }
  if (!res.ok) return { error: 'Could not start the upload. Try again in a moment.' }
  return res.json()
}

/** Step 2 of a square photo: published, or what to tell the member. */
async function finishSquarePhoto(path: string, say: { failed: string; forbidden?: string }): Promise<{ error?: string }> {
  const res = await api(path, { method: 'POST' })
  if (res.status === 401) redirect('/login')
  if (res.status === 403 && say.forbidden) return { error: say.forbidden }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { code?: string }
    const messages: Record<string, string> = {
      not_an_image: 'That file is not a JPEG, PNG or WebP image.',
      too_large: 'That image is too large. The limit is 5 MB.',
      blocked: 'That image cannot be used.',
    }
    return { error: messages[body.code ?? ''] ?? 'The upload did not finish. Try again.' }
  }
  if (res.status === 503) return { error: 'Images cannot be checked right now. Try again in a few minutes.' }
  if (!res.ok) return { error: say.failed }
  refresh()
  return {}
}

export async function startAvatarUpload(contentType: string, bytes: number): Promise<UploadTicket> {
  return startSquarePhoto('/v1/me/avatar/upload', contentType, bytes, { tooMany: 'You have changed your photo a lot. Try again in an hour.' })
}

export async function finishAvatarUpload(mediaId: string): Promise<{ error?: string }> {
  return finishSquarePhoto(`/v1/me/avatar/${encodeURIComponent(mediaId)}/complete`, { failed: 'Could not save your photo. Try again in a moment.' })
}

// --- Post images: same two steps, then the browser waits for the background job. ---

export type ImageStatus = 'pending' | 'processing' | 'ready' | 'failed'

export async function startPostImageUpload(contentType: string, bytes: number): Promise<UploadTicket> {
  const res = await api('/v1/me/images/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contentType, bytes }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You have added a lot of images. Wait a few minutes and try again.' }
  if (res.status === 400) return { error: 'Choose a JPEG, PNG, WebP or GIF under 10 MB.' }
  if (!res.ok) return { error: 'Could not start the upload. Try again in a moment.' }
  return res.json()
}

export async function finishPostImageUpload(mediaId: string): Promise<{ status: ImageStatus } | { error: string }> {
  const res = await api(`/v1/me/images/${encodeURIComponent(mediaId)}/complete`, { method: 'POST' })
  if (res.status === 401) redirect('/login')
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { code?: string }
    return { error: body.code === 'too_large' ? 'That image is too large. The limit is 10 MB.' : 'The upload did not finish. Try again.' }
  }
  if (!res.ok) return { error: 'Could not save that image. Try again in a moment.' }
  return res.json()
}

/** Null when the upload is gone (abandoned, or never this member's). Throws on other failures. */
export async function postImageStatus(mediaId: string): Promise<ImageStatus | null> {
  const res = await api(`/v1/me/images/${encodeURIComponent(mediaId)}`)
  if (res.status === 401) redirect('/login')
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`API image status responded ${res.status}`)
  return ((await res.json()) as { status: ImageStatus }).status
}

// --- Post video (docs/adr/0019): parts go straight to storage, then the browser waits for the worker. ---

export type VideoPlan = {
  mediaId: string
  partSize: number
  totalParts: number
  done: { partNumber: number; size: number }[]
  parts: { partNumber: number; url: string; bytes: number }[]
}
export type VideoState = 'uploading' | 'processing' | 'quarantined' | 'ready' | 'rejected' | 'failed'
export type VideoStatus = {
  status: VideoState
  reason: 'too_long' | 'too_short' | 'too_large' | 'too_big_picture' | 'not_a_video' | null
  video: PostVideo | null
}

// The limits themselves are told before sending, from the API's own (lib/video.ts); these are the server's backstop.
const VIDEO_REFUSALS: Record<string, string> = {
  too_large: 'That video is too large to post.',
  too_long: 'That video is too long to post.',
  bad_type: 'Choose an MP4, MOV or WebM video.',
  too_many_videos: 'You have the most videos allowed. Delete a post with a video first.',
  not_eligible: 'Video is not available to your account yet.',
  bad_parts: 'The upload did not finish. Try again.',
}

async function refusal(res: Response): Promise<{ error: string }> {
  if (res.status === 401) redirect('/login')
  if (res.status === 404) return { error: 'Video is not available right now.' }
  if (res.status === 429) return { error: 'You have started a lot of videos. Wait a while and try again.' }
  const body = (await res.json().catch(() => ({}))) as { code?: string }
  return { error: VIDEO_REFUSALS[body.code ?? ''] ?? 'Could not upload that video. Try again in a moment.' }
}

export async function startVideoUpload(contentType: string, bytes: number, durationMs?: number): Promise<VideoPlan | { error: string }> {
  const res = await api('/v1/me/videos/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contentType, bytes, ...(durationMs === undefined ? {} : { durationMs: Math.round(durationMs) }) }),
  }).catch(() => null)
  if (!res) return { error: 'Could not start the upload. Check your connection and try again.' }
  return res.ok ? res.json() : refusal(res)
}

/** After a lost connection: which parts storage already holds, and fresh addresses for the rest. */
export async function resumeVideoUpload(mediaId: string): Promise<VideoPlan | { error: string }> {
  const res = await api(`/v1/me/videos/${encodeURIComponent(mediaId)}/upload`).catch(() => null)
  if (!res) return { error: 'Could not reach the server. Check your connection and try again.' }
  return res.ok ? res.json() : refusal(res)
}

export async function completeVideoUpload(mediaId: string): Promise<VideoStatus | { error: string }> {
  const res = await api(`/v1/me/videos/${encodeURIComponent(mediaId)}/complete`, { method: 'POST' }).catch(() => null)
  if (!res) return { error: 'Could not finish the upload. Check your connection and try again.' }
  return res.ok ? res.json() : refusal(res)
}

/** Null when the video is gone (abandoned, or never this member's). Throws on other failures. */
export async function videoStatus(mediaId: string): Promise<VideoStatus | null> {
  const res = await api(`/v1/me/videos/${encodeURIComponent(mediaId)}`)
  if (res.status === 401) redirect('/login')
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`API video status responded ${res.status}`)
  return res.json()
}

export async function removeVideo(mediaId: string): Promise<void> {
  await api(`/v1/me/videos/${encodeURIComponent(mediaId)}`, { method: 'DELETE' }).catch(() => null)
}

export async function removeAvatar(): Promise<void> {
  const res = await api('/v1/me/avatar', { method: 'DELETE' })
  if (res.status === 401) redirect('/login')
  refresh()
}

// --- Community photo: the same steps, for the community's moderators. ---

const photoPath = (slug: string) => `/v1/communities/${encodeURIComponent(slug)}/photo`

const notAModerator = 'Only the moderators of this community can change its photo.'

export async function startCommunityPhotoUpload(slug: string, contentType: string, bytes: number): Promise<UploadTicket> {
  return startSquarePhoto(`${photoPath(slug)}/upload`, contentType, bytes, {
    tooMany: 'You have changed photos a lot. Try again in an hour.',
    forbidden: notAModerator,
  })
}

export async function finishCommunityPhotoUpload(slug: string, mediaId: string): Promise<{ error?: string }> {
  return finishSquarePhoto(`${photoPath(slug)}/${encodeURIComponent(mediaId)}/complete`, {
    failed: 'Could not save the photo. Try again in a moment.',
    forbidden: notAModerator,
  })
}

/** `takeDown` is a site moderator's logged decision; otherwise the photo is simply deleted. */
export async function removeCommunityPhoto(slug: string, takeDown = false): Promise<{ error?: string }> {
  const res = takeDown
    ? await api(`/v1/moderation/communities/${encodeURIComponent(slug)}/photo/remove`, { method: 'POST' })
    : await api(photoPath(slug), { method: 'DELETE' })
  if (res.status === 401) redirect('/login')
  if (res.status === 403) return { error: notAModerator }
  if (!res.ok && res.status !== 400) return { error: 'Could not remove the photo. Try again in a moment.' }
  refresh()
  return {}
}

export async function submitReport(_prev: FormState, formData: FormData): Promise<FormState> {
  const postId = String(formData.get('postId') ?? '') || undefined
  const handle = String(formData.get('handle') ?? '') || undefined
  const communitySlug = String(formData.get('community') ?? '') || undefined
  const school = String(formData.get('school') ?? '') || undefined
  // Report this school (docs/adr/0052): to site moderators, then back to the school's page.
  if (school) return reportSchool(school, formData)
  // Report a safety concern names nothing: what happened is in the details, which it requires.
  const concern = !postId && !handle && !communitySlug
  const details = String(formData.get('details') ?? '')
  if (concern && details.trim().length < 10) return { error: 'Tell us what happened (at least 10 characters).' }
  const res = await api(concern ? '/v1/reports/concern' : '/v1/reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(concern ? {} : postId ? { postId } : communitySlug ? { communitySlug } : { handle }),
      reason: String(formData.get('reason') ?? ''),
      details,
    }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You have sent a lot of reports. Please try again later.' }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: string }
    return { error: typeof body.message === 'string' && body.message.length < 80 ? `Could not send: ${body.message}.` : 'Choose a reason and try again.' }
  }
  if (!res.ok) return { error: 'Could not send the report. Try again in a moment.' }
  return { done: true }
}

/** Report this school: its own route, with the reasons a school can be reported for; lands on its page with a note. */
async function reportSchool(slug: string, formData: FormData): Promise<FormState> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return { error: 'That school is not here.' }
  const res = await api(`/v1/schools/${encodeURIComponent(slug)}/report`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason: String(formData.get('reason') ?? ''), details: String(formData.get('details') ?? '') }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 429) return { error: 'You have sent a lot of reports. Please try again later.' }
  if (res.status === 400) return { error: 'Choose a reason and try again.' }
  if (res.status === 409 || res.status === 404) {
    // "You have reported this school already", or it is not there: the API's own words.
    const body = (await res.json().catch(() => ({}))) as { message?: unknown }
    return { error: typeof body.message === 'string' && !body.message.startsWith('✖') ? body.message : 'Could not send the report. Try again in a moment.' }
  }
  if (!res.ok) return { error: 'Could not send the report. Try again in a moment.' }
  redirect(`/schools/${encodeURIComponent(slug)}?reported=1`)
}

export async function submitAppeal(_prev: FormState, formData: FormData): Promise<FormState> {
  const message = String(formData.get('message') ?? '')
  const res = await api('/v1/appeals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  })
  if (res.status === 400) return { error: 'Tell us a little more (at least 10 characters).' }
  if (!res.ok) return { error: 'Could not send your appeal. Try again in a moment.' }
  return { done: true }
}

export async function resolveReport(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  const res = await api(`/v1/moderation/reports/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // The button that was pressed names the decision.
    body: JSON.stringify({ resolution: String(formData.get('resolution') ?? ''), note: String(formData.get('note') ?? '') }),
  })
  if (res.status === 401) redirect('/login')
  refresh()
}

/**
 * A site moderator approves Keke's news for the day with the stories they kept,
 * in their own words, or skips the day (docs/adr/0030). The button pressed decides.
 */
export async function decideKekeNews(_prev: FormState, formData: FormData): Promise<FormState> {
  const day = String(formData.get('day') ?? '')
  const skip = formData.get('decision') === 'skip'
  const count = Number(formData.get('count') ?? 0)
  const stories = Array.from({ length: Math.min(count, 20) }, (_, index) => index)
    .filter((index) => formData.get(`keep_${index}`) === 'on')
    .map((index) => ({ index, sentence: String(formData.get(`sentence_${index}`) ?? '').trim() }))
  if (!skip && stories.length === 0) return { error: 'Keep at least one story, or skip today.' }
  if (!skip && stories.some((s) => !s.sentence)) return { error: 'A story you keep needs its sentence.' }
  const res = await api(`/v1/keke/news/${encodeURIComponent(day)}/${skip ? 'skip' : 'approve'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: skip ? '{}' : JSON.stringify({ stories }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown }
    return { error: typeof body.message === 'string' && body.message.length < 160 ? `Not saved: ${body.message}.` : 'Not saved. Check the stories.' }
  }
  if (!res.ok) return { error: 'Could not save that. Try again in a moment.' }
  refresh()
  return { done: true }
}

/** A site moderator turns a feature on or off, or limits it to some members (docs/feature-flags.md). */
export async function setFlag(_prev: FormState, formData: FormData): Promise<FormState> {
  const key = String(formData.get('key') ?? '')
  const mode = String(formData.get('mode') ?? 'default')
  const handles = String(formData.get('handles') ?? '')
    .split(/[\s,]+/)
    .map((h) => h.replace(/^@/, '').trim().toLowerCase())
    .filter(Boolean)
  if (mode === 'list' && handles.length === 0) return { error: 'Name at least one member, or choose another setting.' }
  const enabled = mode === 'on' ? true : mode === 'off' ? false : null
  const res = await api(`/v1/admin/flags/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled, handles: mode === 'list' ? handles : [] }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: string }
    return { error: typeof body.message === 'string' && body.message.length < 160 ? body.message : 'Check the handles.' }
  }
  if (!res.ok) return { error: 'Could not change that. Try again in a moment.' }
  refresh()
  return { done: true }
}

/** A site moderator makes someone a community moderator, or stops them being one. */
export async function setCommunityModerator(_prev: FormState, formData: FormData): Promise<FormState> {
  const slug = String(formData.get('community') ?? '')
  const handle = String(formData.get('handle') ?? '').trim().replace(/^@/, '').toLowerCase()
  const on = formData.get('on') === '1'
  const res = await api(`/v1/moderation/communities/${encodeURIComponent(slug)}/moderators/${encodeURIComponent(handle)}`, {
    method: on ? 'PUT' : 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ note: String(formData.get('note') ?? '') }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: string }
    const message = typeof body.message === 'string' && body.message.length < 120 ? body.message : 'check the handle'
    return { error: `Could not change that: ${message}.` }
  }
  if (!res.ok) return { error: 'Could not change that. Try again in a moment.' }
  refresh()
  return { done: true }
}

export type NewCommunityState = { error?: string; created?: { slug: string; name: string } }

/** A site moderator makes a community, with its first moderator if one is named. */
export async function createCommunity(_prev: NewCommunityState, formData: FormData): Promise<NewCommunityState> {
  const community = newCommunityFromForm(formData)
  if (!isCommunityAddress(community.slug)) {
    return { error: 'The address needs 3 to 40 letters or numbers, with one hyphen between words.' }
  }
  const res = await api('/v1/moderation/communities', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(community),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 403) return { error: 'Only site moderators can create communities.' }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown }
    // The API's own refusals are one plain line; an input check's report starts with ✖.
    const line = typeof body.message === 'string' ? (body.message.split('\n')[0] ?? '').replace(/^✖\s*/, '') : ''
    return { error: line && line.length < 120 ? `Could not create it: ${line}.` : 'Could not create it. Check each field.' }
  }
  if (!res.ok) return { error: 'Could not create it. Try again in a moment.' }
  refresh()
  return { created: { slug: community.slug, name: community.name } }
}

export type PromiseBookPostState = { error?: string; posted?: { id: string; kind: 'entry' | 'update' } }

/** What the API's refusal of a Promise Book post means, in one line for the moderator. */
async function promiseBookRefusal(res: Response): Promise<PromiseBookPostState> {
  if (res.status === 401) redirect('/login')
  if (res.status === 403) return { error: 'Only site moderators can post as the Promise Book.' }
  if (res.status === 404) return { error: 'The Promise Book is not open to you. Its flag is off.' }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { code?: unknown }
    if (body.code === 'story_gone') return { error: 'That entry is no longer there. Reload the page and choose another.' }
    return { error: `Could not post it. Check the text: 1 to ${ENTRY_MAX} characters.` }
  }
  return { error: 'Could not post it. Try again in a moment.' }
}

/** A new Promise Book entry, posted as @promisebook by a site moderator (promise-book-plan.md). */
export async function postPromiseEntry(_prev: PromiseBookPostState, formData: FormData): Promise<PromiseBookPostState> {
  const text = String(formData.get('text') ?? '').trim()
  if (!text) return { error: 'Write the entry first.' }
  const res = await api('/v1/moderation/promise-book/entries', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!res.ok) return promiseBookRefusal(res)
  const { id } = (await res.json()) as { id: string }
  refresh()
  return { posted: { id, kind: 'entry' } }
}

/** An update to one of the Promise Book's entries. Its followers are told. */
export async function addPromiseUpdate(_prev: PromiseBookPostState, formData: FormData): Promise<PromiseBookPostState> {
  const story = String(formData.get('story') ?? '')
  const text = String(formData.get('text') ?? '').trim()
  if (!/^[0-9a-f-]{36}$/.test(story)) return { error: 'Choose the entry to update.' }
  if (!text) return { error: 'Write the update first.' }
  const res = await api(`/v1/moderation/promise-book/entries/${encodeURIComponent(story)}/updates`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!res.ok) return promiseBookRefusal(res)
  const { id } = (await res.json()) as { id: string }
  refresh()
  return { posted: { id, kind: 'update' } }
}

/** Closes or opens replies on every Promise Book post at once. */
export async function setPromiseReplies(formData: FormData): Promise<void> {
  const res = await api('/v1/moderation/promise-book/replies', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ open: formData.get('replies') === 'open' }),
  })
  if (res.status === 401) redirect('/login')
  await res.body?.cancel()
  refresh()
}

export type FeaturedState = { error?: string; saved?: number; count?: number }

/** A site moderator sets the featured communities, in order: first in every list of communities. */
export async function setFeaturedCommunities(_prev: FeaturedState, formData: FormData): Promise<FeaturedState> {
  const slugs = featuredFromForm(formData)
  const note = String(formData.get('note') ?? '').trim()
  const res = await api('/v1/moderation/communities/featured', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slugs, note }),
  })
  if (res.status === 401) redirect('/login')
  if (res.status === 403) return { error: 'Only site moderators can choose the featured communities.' }
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown }
    const line = typeof body.message === 'string' ? (body.message.split('\n')[0] ?? '').replace(/^✖\s*/, '') : ''
    return { error: line && line.length < 120 ? `Could not save them: ${line}.` : 'Could not save them. Choose each community once.' }
  }
  if (!res.ok) return { error: 'Could not save them. Try again in a moment.' }
  refresh()
  return { saved: Date.now(), count: slugs.length }
}

export async function restorePost(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  await api(`/v1/moderation/posts/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  refresh()
}

/** Takes a moderator's sensitive mark off a post, on appeal (ADR 0020). */
export async function unlabelPost(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  await api(`/v1/moderation/posts/${encodeURIComponent(id)}/unlabel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  refresh()
}

/** Takes a moderator's Unverified result label off a post (ADR 0049). Site moderators only. */
export async function unlabelUnverified(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '')
  await api(`/v1/moderation/posts/${encodeURIComponent(id)}/unlabel-unverified`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  refresh()
}

export async function setFollow(formData: FormData): Promise<void> {
  const handle = String(formData.get('handle') ?? '')
  const method = formData.get('on') === '1' ? 'PUT' : 'DELETE'
  const res = await api(`/v1/members/${encodeURIComponent(handle)}/follow`, { method })
  if (res.status === 401) redirect('/login')
  refresh()
}

/** A handle as the API takes it; anything else is refused before it is sent. */
const HANDLE = /^[a-z0-9_]{3,20}$/

/**
 * The same as setFollow, for a Follow button in a list of people when JavaScript
 * runs: the button already shows the change, so the page is left alone. On a long
 * list a re-render would resend every row the reader has loaded.
 */
export async function toggleFollow(handle: string, on: boolean): Promise<{ ok: boolean }> {
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return { ok: false }
  const res = await api(`/v1/members/${encodeURIComponent(handle)}/follow`, { method: on ? 'PUT' : 'DELETE' })
  if (res.status === 401) redirect('/login')
  return { ok: res.ok }
}

/** The next page of a list on a profile, for the list to add under what it shows (app/ui/follow-list.tsx). */
export async function loadFollowList(handle: string, list: FollowList, cursor: string): Promise<FollowListPage | { error: true }> {
  if (typeof handle !== 'string' || !HANDLE.test(handle) || !FOLLOW_LISTS.includes(list) || typeof cursor !== 'string' || cursor.length > 200) {
    return { error: true }
  }
  const page = await getFollowList(handle, list, cursor).catch(() => null)
  return page && typeof page === 'object' && 'members' in page ? page : { error: true }
}

// --- The welcome flow (/welcome). Plain forms, so they work before JavaScript loads. ---

/**
 * A newcomer reaches the welcome flow once their account exists, so the age /join
 * kept in a cookie for Kratos (the 18+ box, or a date of birth while those are
 * asked) is no longer needed: the API has its age record. Forgotten when they
 * finish or skip setup; it expires within the hour anyway.
 */
async function forgetBirthDate() {
  const jar = await cookies()
  if (jar.has(AGE_COOKIE)) jar.delete(AGE_COOKIE)
}

/**
 * The first step's form: the name typed there, then on to communities. The photo
 * saves by itself as soon as it is chosen (AvatarUploader). A name left as it was
 * saves nothing, so passing through the step uses none of the hourly profile changes.
 */
export async function saveWelcomeName(formData: FormData): Promise<void> {
  const viewer = await getViewer()
  if (viewer.state === 'anonymous') redirect('/login')
  if (viewer.state !== 'member') redirect('/')
  const name = String(formData.get('displayName') ?? '').trim()
  if (name !== (viewer.me.displayName ?? '')) {
    const res = await api('/v1/me/profile', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      // The bio is required by the API: send the one they have, unchanged.
      body: JSON.stringify({ displayName: name, bio: viewer.me.bio }),
    }).catch(() => null)
    if (res?.status === 401) redirect('/login')
    if (!res?.ok) redirect(welcomePath('profile', [], res?.status === 429 ? 'busy' : res?.status === 400 ? 'name' : 'failed'))
    refresh()
  }
  redirect(welcomePath('communities', []))
}

/**
 * Step 3's form: joins the communities chosen in step 2 and follows the people
 * ticked in step 3, all at once, which finishes setup. Then comes the offer of
 * notifications, and after it the Following feed with a nudge to post. "Skip this
 * step" still joins the communities.
 */
export async function finishOnboarding(formData: FormData): Promise<void> {
  const choices = choicesFromForm(formData)
  const res = await api('/v1/me/onboarding/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(choices),
  }).catch(() => null)
  if (res?.status === 401) redirect('/login')
  if (!res?.ok) redirect(welcomePath('people', choices.communities, res?.status === 429 ? 'busy' : 'failed'))
  await forgetBirthDate()
  // The side rail, in the shared layout, lists communities with Join buttons.
  refresh()
  redirect(welcomePath('notifications', []))
}

/** Leaves the welcome flow without joining or following anyone. It is not shown again. */
export async function skipOnboarding(): Promise<void> {
  const res = await api('/v1/me/onboarding/skip', { method: 'POST' }).catch(() => null)
  if (res?.status === 401) redirect('/login')
  if (!res?.ok) redirect(welcomePath('profile', [], res?.status === 429 ? 'busy' : 'failed'))
  await forgetBirthDate()
  redirect('/')
}

/** The date of birth on /join as chosen, so a mistake is put right without choosing it all again. */
export type BirthFields = { day: string; month: string; year: string }

export type JoinState = {
  error?: string
  dateError?: string
  confirmError?: string
  ageError?: string
  code?: string
  birth?: BirthFields
  confirmed?: boolean
  /** The "I am 18 or older" box, while /join asks for it instead of a date of birth. */
  adult?: boolean
  next?: string
}

/** Digits only, at most `max` of them. */
const digits = (formData: FormData, name: string, max: number) =>
  String(formData.get(name) ?? '').replace(/\D/g, '').slice(0, max)

/** YYYY-MM-DD from the three fields, or null if one is missing. Whether it is a real day is the API's call. */
function birthDateOf({ day, month, year }: BirthFields): string | null {
  if (!day || !month || year.length !== 4) return null
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

/** The cookies /join sets for Kratos's signup: an hour, never readable by scripts. */
const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: 60 * 60,
} as const

export async function acceptInvite(_prev: JoinState, formData: FormData): Promise<JoinState> {
  const typed = String(formData.get('code') ?? '').slice(0, 40)
  // Letters and digits only: this value goes into a cookie that Kratos reads raw.
  const code = typed.toUpperCase().replace(/[^0-9A-Z]/g, '')
  const jar = await cookies()
  // Refused for their age in the last day: refused again, whatever date comes
  // now, so changing the year and sending again does not work straight away.
  // That stops only the laziest retry; it is not a control (ADR 0020, section 1).
  if (jar.has(AGE_REFUSED_COOKIE)) {
    return {
      code: typed,
      ageError: 'Sorry, you cannot join HeyNaija yet. If you made a mistake with your date of birth, write to contact@heynaija.ng.',
    }
  }

  // Whether to ask for a date of birth or the "I am 18 or older" box is the API's
  // call (BIRTH_DATE_ENABLED, off since 8 November 2026), as are who may join and
  // whether they need an invite (the inviteOnly flag); its registration webhook
  // decides again.
  const { asksBirthDate, needsInvite } = await getSignupAge()
  if (!asksBirthDate) {
    const adult = formData.get('adult') === 'yes'
    if (!adult) {
      return { code: typed, adult, confirmError: 'HeyNaija is open to people aged 18 or older. Confirm your age to continue.' }
    }
    return checkInviteAndSignUp(code, typed, needsInvite, AGE_COOKIE_VALUE, { adult })
  }

  const birth = { day: digits(formData, 'day', 2), month: digits(formData, 'month', 2), year: digits(formData, 'year', 4) }
  const confirmed = formData.get('confirm') === 'yes'
  const birthDate = birthDateOf(birth)
  if (!birthDate) {
    return { code: typed, birth, confirmed, dateError: 'Choose the day, the month and the year you were born.' }
  }
  if (!confirmed) return { code: typed, birth, confirmed, confirmError: 'Confirm that this is your real date of birth.' }

  const ageRes = await api('/v1/signup/age', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ birthDate }),
  }).catch(() => null)
  if (!ageRes?.ok) return { code: typed, birth, confirmed, dateError: 'Could not check your date of birth just now. Try again in a moment.' }
  const age = (await ageRes.json()) as { outcome: 'allowed' | 'not_a_date' | 'too_young'; joinAge: number }
  if (age.outcome === 'not_a_date') {
    return { code: typed, birth, confirmed, dateError: 'That date is not possible. Check the day, the month and the year.' }
  }
  if (age.outcome === 'too_young') {
    jar.set(AGE_REFUSED_COOKIE, 'refused', { ...AUTH_COOKIE_OPTIONS, maxAge: 24 * 60 * 60 })
    // Nothing is kept, and the date is not sent back into the form.
    return { code: typed, ageError: `Sorry, you cannot join HeyNaija yet: it is open to people aged ${age.joinAge} and over.` }
  }
  return checkInviteAndSignUp(code, typed, needsInvite, birthDate, { birth, confirmed })
}

/**
 * Checks the invite code, then sends the browser to Kratos's signup with the
 * code and the stated age (`age`: the 18+ box's value, or a date of birth) in
 * cookies. Kratos hands both to the API, which keeps the age record; the welcome
 * flow forgets the age. `kept` is what the form shows again if the code fails.
 * While joining needs no invite (`needsInvite` false) the code is not checked:
 * one from an invite link goes along for the API to record, and without one no
 * invite cookie is set.
 */
async function checkInviteAndSignUp(code: string, typed: string, needsInvite: boolean, age: string, kept: JoinState): Promise<JoinState> {
  if (needsInvite) {
    const res = await api('/v1/invites/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    if (!res.ok) return { code: typed, ...kept, error: 'Could not check that code. Try again in a moment.' }
    if (!((await res.json()) as { usable: boolean }).usable) {
      return { code: typed, ...kept, error: 'That code is not valid. Check it, or ask whoever invited you for a new one.' }
    }
  }

  const jar = await cookies()
  if (code) jar.set(INVITE_COOKIE, code, AUTH_COOKIE_OPTIONS)
  jar.set(AGE_COOKIE, age, AUTH_COOKIE_OPTIONS)
  // Not redirect(): for a server action Next renders the redirect target on the
  // server, so Kratos's anti-CSRF cookie never reaches the browser and /signup is
  // rendered without the invite cookie, which sends the visitor back to /join.
  // The form navigates the browser itself instead.
  return { next: startAuthUrl('registration') }
}

export type BirthDateState = {
  error?: string
  dateError?: string
  confirmError?: string
  birth?: BirthFields
  confirmed?: boolean
}

/**
 * A member who joined before signup asked for a date of birth gives theirs, on
 * /birth-date, the only page they see until they do (ADR 0020, section 1). The
 * API keeps it and decides what an age under 18 means; whatever it decided, the
 * home page then shows them where they stand.
 */
export async function giveBirthDate(_prev: BirthDateState, formData: FormData): Promise<BirthDateState> {
  const birth = { day: digits(formData, 'day', 2), month: digits(formData, 'month', 2), year: digits(formData, 'year', 4) }
  const confirmed = formData.get('confirm') === 'yes'
  const birthDate = birthDateOf(birth)
  if (!birthDate) {
    return { birth, confirmed, dateError: 'Choose the day, the month and the year you were born.' }
  }
  if (!confirmed) return { birth, confirmed, confirmError: 'Confirm that this is your real date of birth.' }

  const res = await api('/v1/me/birth-date', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ birthDate }),
    cache: 'no-store',
  }).catch(() => null)
  if (res?.status === 401) redirect('/login')
  if (res?.status === 429) return { birth, confirmed, error: 'You have tried several times in a minute. Wait a minute and try again.' }
  if (!res?.ok) return { birth, confirmed, error: 'Your date of birth could not be saved just now. Try again in a moment.' }
  const { outcome } = (await res.json()) as { outcome: 'recorded' | 'already_given' | 'not_a_date' | 'suspended' }
  if (outcome === 'not_a_date') return { birth, confirmed, dateError: 'That date is not possible. Check the day, the month and the year.' }
  redirect('/')
}

/**
 * What the account deletion form shows: an error, or Kratos's sign-in to confirm
 * it is them (`next`), which the form opens itself and, if that fails, offers
 * as a link. Not redirect(), as in acceptInvite: Kratos must set its cookies in
 * the browser itself. (Without JavaScript there is no form state to draw, so
 * requestAccountDeletion redirects instead: see there.)
 */
export type DeletionFormState = { error?: string; next?: { href: string; label: string } }

/**
 * Asks for the member's account to be deleted (docs/adr/0016), then lands on a
 * page with the date. The API ends every session, this one too, and Kratos's
 * logout (and so /logout) refuses a session that has ended, so this browser just
 * forgets its cookie. Its push subscription goes too: nothing is pushed to an
 * account waiting for deletion, and the erase deletes the subscriptions.
 *
 * The form says whether JavaScript runs (`js`). With it, a refusal or the sign-in
 * step is returned for the form to draw. Without it a production build cannot
 * draw form state into the prerendered page, so a refusal redirects to its page
 * (refusalPath) and the sign-in step to Kratos, a plain redirect the browser
 * follows with Kratos's cookies.
 */
export async function requestAccountDeletion(_prev: DeletionFormState, formData: FormData): Promise<DeletionFormState> {
  const viaScript = formData.get('js') === '1'
  const refuse = (refusal: Refusal, message: string): DeletionFormState =>
    viaScript ? { error: message } : redirect(refusalPath(refusal))
  const res = await api('/v1/me/deletion', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirmHandle: String(formData.get('confirmHandle') ?? '') }),
    cache: 'no-store',
  }).catch(() => null)
  if (!res) return refuse('unavailable', 'Your account could not be deleted just now. Check your connection and try again.')

  const answer = deletionAnswer(res.status, await res.json().catch(() => ({})))
  if (answer.kind === 'signed_out') redirect('/login')
  if (answer.kind === 'error') return refuse(answer.refusal, answer.message)
  if (answer.kind === 'reauth') {
    const href = reauthUrl(new URL(DELETION_REAUTHED_PATH, siteOrigin).href)
    return viaScript ? { next: { href, label: 'Sign in again' } } : redirect(href)
  }

  await forgetEndedSession()
  const jar = await cookies()
  jar.delete(PUSH_COOKIE)
  jar.delete(FLASH_COOKIE)
  jar.set(DELETION_COOKIE, answer.scheduledFor, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: DELETION_SCHEDULED_PATH,
    maxAge: 60 * 60,
  })
  redirect(DELETION_SCHEDULED_PATH)
}

/**
 * Calls off the deletion of a member who signed in again during the grace period.
 * The page is drawn again, as the member it is now: home shows the feed.
 */
export async function cancelAccountDeletion(_prev: FormState, _formData: FormData): Promise<FormState> {
  const res = await api('/v1/me/deletion', { method: 'DELETE', cache: 'no-store' }).catch(() => null)
  if (!res) return { error: 'The deletion could not be cancelled just now. Check your connection and try again.' }
  const answer = cancelAnswer(res.status, await res.json().catch(() => ({})))
  if (answer?.kind === 'signed_out') redirect('/login')
  if (answer) return { error: answer.message }
  refresh()
  return { done: true }
}

/** Saves how much media the reader wants. A plain form post, so it works without JavaScript. */
export async function setDataMode(formData: FormData) {
  const mode = dataMode(String(formData.get('mode') ?? ''))
  ;(await cookies()).set(DATA_COOKIE, mode, {
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: DATA_COOKIE_MAX_AGE,
  })
  redirect('/settings')
}
