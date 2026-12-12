// A round as the host's form edits it (docs/adr/0028, phase 7); shared by the server pages and the form.

import type { TriviaHostsIn } from '@/lib/api'
import type { FileQuestion } from '@/lib/trivia-file'

/** A picture being added to a question, or as the round's poster: from choosing it to the server having checked it. */
export type PictureDraft = {
  /** The uploaded image's id, once the upload has started. */
  mediaId: string | null
  /** What the form shows: a local copy while uploading, the resized one once saved. */
  preview: string
  status: 'uploading' | 'processing' | 'ready' | 'failed'
  error: string | null
  /** For people who cannot see it. */
  alt: string
}

export type QuestionDraft = {
  kind: 'choice' | 'typed'
  prompt: string
  choices: string[]
  correctChoice: number
  /** One accepted answer a line. */
  accepted: string
  explanation: string
  image: PictureDraft | null
}

export type RoundDraft = {
  id?: string
  title: string
  community: string
  /** Lagos time, as a datetime-local value. */
  startsAt: string
  /** On the schedule: The Arbiter has posted it, so its community and poster are fixed. */
  scheduled?: boolean
  secondsPerQuestion: number
  autoAdvance: boolean
  /** The picture on The Arbiter's post about the round, or none. */
  poster: PictureDraft | null
  questions: QuestionDraft[]
}

type Place = { slug: string; name: string }

/** Where the host may post a round: Game Night (the form's empty choice) or not, and which communities. */
export type HostPlaces = { gameNight: boolean; communities: Place[] }

/**
 * The form's **Posted in** choices. A site moderator (`hostsIn` null) has Game Night and every
 * community but Game Night and Chess Arena, chess's own. A community moderator has the
 * communities they moderate, and Game Night only if they moderate it. `current`, the round's
 * own community, is kept, so the choice shows what the round has.
 */
export function hostPlaces(hostsIn: TriviaHostsIn, all: Place[], current: Place | null = null): HostPlaces {
  const places = hostsIn ? hostsIn.communities : all.filter((c) => c.slug !== 'game-night' && c.slug !== 'chess-arena')
  const communities = places.map((c) => ({ slug: c.slug, name: c.name }))
  if (current && !communities.some((c) => c.slug === current.slug)) communities.push({ slug: current.slug, name: current.name })
  return { gameNight: hostsIn ? hostsIn.gameNight : true, communities }
}

/** The choice a new round starts with: Game Night where the host may post there, else their first community. */
export const firstPlace = (places: HostPlaces): string => (places.gameNight ? '' : places.communities[0]?.slug ?? '')

export const blankQuestion = (kind: QuestionDraft['kind'] = 'choice'): QuestionDraft => ({
  kind,
  prompt: '',
  choices: ['', '', '', ''],
  correctChoice: 0,
  accepted: '',
  explanation: '',
  image: null,
})

/** Nothing written in it yet, like the empty question a new round starts with. */
export const isBlankQuestion = (q: QuestionDraft) =>
  !q.prompt.trim() && q.choices.every((c) => !c.trim()) && !q.accepted.trim() && !q.explanation.trim() && !q.image

/** A question from an imported file, as the form edits it. */
export const draftFromFile = (q: FileQuestion): QuestionDraft =>
  q.kind === 'choice'
    ? { ...blankQuestion('choice'), prompt: q.prompt, choices: [...q.choices, '', '', '', ''].slice(0, 4), correctChoice: q.correctChoice, explanation: q.explanation }
    : { ...blankQuestion('typed'), prompt: q.prompt, accepted: q.accepted.join('\n'), explanation: q.explanation }

/** What stops the form being saved while a picture is still on its way, in the host's words; null when nothing does. */
export function pictureNotReady(draft: RoundDraft): string | null {
  if (draft.poster && draft.poster.status !== 'ready') return 'The poster is not ready. Wait for it to finish, or remove it.'
  const waiting = draft.questions.findIndex((q) => q.image && q.image.status !== 'ready')
  return waiting >= 0 ? `Question ${waiting + 1}’s picture is not ready. Wait for it to finish, or remove it.` : null
}

const picture = (p: PictureDraft | null) => (p?.mediaId ? { id: p.mediaId, alt: p.alt } : null)

/** The round as the API takes it (POST and PUT /v1/games/trivia/rounds), which checks it all again. */
export function roundBody(draft: RoundDraft) {
  return {
    title: draft.title,
    community: draft.community || null,
    poster: picture(draft.poster),
    startsAt: `${draft.startsAt}:00+01:00`,
    secondsPerQuestion: draft.secondsPerQuestion,
    autoAdvance: draft.autoAdvance,
    questions: draft.questions.map((q) => {
      const image = picture(q.image)
      if (q.kind === 'typed') {
        return { kind: 'typed', prompt: q.prompt, accepted: q.accepted.split('\n').map((a) => a.trim()).filter(Boolean), explanation: q.explanation || null, image }
      }
      // Empty choice boxes are left out, and the right one keeps its place among those left.
      const kept = q.choices.map((text, i) => ({ text: text.trim(), i })).filter((c) => c.text)
      return {
        kind: 'choice',
        prompt: q.prompt,
        choices: kept.map((c) => c.text),
        correctChoice: kept.findIndex((c) => c.i === q.correctChoice),
        explanation: q.explanation || null,
        image,
      }
    }),
  }
}
