// A round as the host's form edits it (docs/adr/0028, phase 7); shared by the server pages and the form.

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
