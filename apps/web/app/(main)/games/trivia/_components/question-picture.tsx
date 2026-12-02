'use client'

import { GifToggle, useGif } from '@/app/ui/use-gif'
import type { TriviaPicture } from '@/lib/api'

type Props = { picture: TriviaPicture; live?: boolean }

/**
 * A question's picture. While the question is open it is the 640 version only, so a
 * phone on a slow connection is not also fetching a large file against the clock;
 * afterwards, the larger one on screens that want it. A GIF has Pause and Play, as in a post.
 */
export function QuestionPicture({ picture, live = false }: Props) {
  // Chosen per GIF, so pausing one does not pause the next.
  return picture.animated ? <QuestionGif key={picture.src} picture={picture} live={live} /> : <Picture picture={picture} live={live} />
}

function QuestionGif({ picture, live }: Props) {
  const { playing, chosen, toggle } = useGif()
  return (
    <div className="trivia-gif">
      <picture>
        {/* Before the page is alive the server cannot know the setting: the browser picks the first frame itself. */}
        {chosen ? null : <source media="(prefers-reduced-motion: reduce)" srcSet={`${picture.src}/still.webp`} />}
        <Picture picture={picture} live={live} still={!playing} />
      </picture>
      <GifToggle playing={playing} onToggle={toggle} />
    </div>
  )
}

function Picture({ picture, live, still = false }: Props & { still?: boolean }) {
  const larger = !live && !still
  return (
    // eslint-disable-next-line @next/next/no-img-element -- already resized to the sizes we need
    <img
      className="trivia-picture"
      src={`${picture.src}/${still ? 'still' : '640'}.webp`}
      srcSet={larger ? `${picture.src}/640.webp 640w, ${picture.src}/1600.webp 1600w` : undefined}
      sizes={larger ? '(min-width: 720px) 640px, 100vw' : undefined}
      alt={picture.alt}
      width={picture.width ?? undefined}
      height={picture.height ?? undefined}
      loading={live ? 'eager' : 'lazy'}
      fetchPriority={live ? 'high' : undefined}
      decoding="async"
    />
  )
}
