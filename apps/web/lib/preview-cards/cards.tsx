import type { CSSProperties, ReactNode } from 'react'

// The preview pictures' layouts, 1200×630, drawn by Satori (next/og): flexbox only,
// inline styles. Colours are the site's light theme (app/globals.css), radius by
// role (12px cards, 6px chips, round avatars only, PLAN.md §6) at double size, since
// a preview shows the picture at about half.

export const C = {
  ground: '#f1f4f2',
  surface: '#ffffff',
  ink: '#10212b',
  muted: '#5c6b76',
  line: '#e3e9e5',
  accent: '#258153',
  accentStrong: '#176541',
  accentSoft: '#eaf4ee',
} as const

const W = 1200
const H = 630

/** The sage ground with one flat white card on it, as the site draws posts. */
export function CardFrame({ children, wordmark }: { children: ReactNode; wordmark: string }) {
  return (
    <div style={{ width: W, height: H, display: 'flex', background: C.ground, padding: 36, fontFamily: 'Plus Jakarta Sans', color: C.ink }}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          background: C.surface,
          border: `2px solid ${C.line}`,
          borderRadius: 24,
          padding: '44px 56px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={wordmark} alt="" height={48} width={144} style={{ position: 'absolute', top: 44, right: 56 }} />
        {children}
      </div>
    </div>
  )
}

/** A member's photo, or the first letter of their name on sage when they have none. */
export function Avatar({ src, name, size }: { src: string | null; name: string; size: number }) {
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" width={size} height={size} style={{ borderRadius: size, objectFit: 'cover' }} />
  }
  const letter = [...name.replace(/^@/, '')][0]?.toUpperCase() ?? 'H'
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: size,
        background: C.accentSoft,
        color: C.accentStrong,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: size * 0.45,
        fontWeight: 700,
      }}
    >
      {letter}
    </div>
  )
}

export function Chip({ children, tone = 'accent' }: { children: ReactNode; tone?: 'accent' | 'plain' }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        fontSize: 24,
        fontWeight: 700,
        padding: '6px 16px',
        borderRadius: 12,
        background: tone === 'accent' ? C.accentSoft : C.ground,
        color: tone === 'accent' ? C.accentStrong : C.muted,
      }}
    >
      {children}
    </div>
  )
}

const oneLine: CSSProperties = { display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }

/** Up to `lines` lines, the last ending in … when the words run on. */
export const clamp = (lines: number): CSSProperties => ({ display: 'block', lineClamp: lines, overflow: 'hidden' })

/** Who wrote it, under the wordmark's line: photo, name, @handle and when. */
export function Byline({ avatar, name, handle, when, size = 88 }: { avatar: string | null; name: string; handle: string; when: string | null; size?: number }) {
  const showHandle = name !== `@${handle}`
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 22, paddingRight: 190 }}>
      <Avatar src={avatar} name={name} size={size} />
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
        <div style={{ ...oneLine, fontSize: 36, fontWeight: 700, lineHeight: 1.2 }}>{name}</div>
        <div style={{ ...oneLine, fontSize: 26, color: C.muted, lineHeight: 1.3 }}>
          {[showHandle ? `@${handle}` : null, when].filter(Boolean).join(' · ')}
        </div>
      </div>
    </div>
  )
}

/** The words of a post, as large as they fit. */
export function PostWords({ text, room }: { text: string; room: 'all' | 'some' | 'little' }) {
  const n = [...text].length
  const size = room === 'all' ? (n <= 80 ? 60 : n <= 140 ? 50 : n <= 210 ? 42 : 36) : room === 'some' ? (n <= 70 ? 42 : 34) : 30
  const lines = room === 'all' ? (size >= 60 ? 3 : size >= 50 ? 4 : size >= 42 ? 5 : 6) : room === 'some' ? (size >= 42 ? 2 : 3) : 2
  return (
    <div style={{ ...clamp(lines), fontSize: size, lineHeight: 1.3, color: C.ink, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</div>
  )
}

export type PollView = { options: { text: string; votes: number; share: number; leading: boolean }[]; footer: string }

/** A poll's options with their share of the votes, as visitors see them. */
export function PollBox({ poll }: { poll: PollView }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {poll.options.map((o, i) => (
        <div key={i} style={{ display: 'flex', position: 'relative', height: 54, borderRadius: 12, border: `2px solid ${C.line}`, overflow: 'hidden' }}>
          <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.max(0, Math.min(100, o.share))}%`, background: C.accentSoft }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '0 20px', fontSize: 26, fontWeight: o.leading ? 700 : 400 }}>
            <div style={{ ...oneLine, maxWidth: 820 }}>{o.text}</div>
            <div style={{ display: 'flex', color: o.leading ? C.accentStrong : C.muted }}>{`${Math.round(o.share)}%`}</div>
          </div>
        </div>
      ))}
      <div style={{ display: 'flex', fontSize: 22, color: C.muted }}>{poll.footer}</div>
    </div>
  )
}

/** The post a quote post quotes, boxed as on the site. */
export function QuoteBox({ name, handle, text, picture }: { name: string; handle: string; text: string; picture: string | null }) {
  return (
    <div style={{ display: 'flex', gap: 20, border: `2px solid ${C.line}`, borderRadius: 20, padding: 22, alignItems: 'center' }}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <div style={{ ...oneLine, fontSize: 24, fontWeight: 700 }}>{name === `@${handle}` ? name : `${name} · @${handle}`}</div>
        <div style={{ ...clamp(2), fontSize: 26, lineHeight: 1.3 }}>{text}</div>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {picture ? <img src={picture} alt="" width={120} height={120} style={{ borderRadius: 12, objectFit: 'cover' }} /> : null}
    </div>
  )
}

/** A link card, as the post shows it: the page's picture, its site and its title. */
export function LinkBox({ site, title, picture, big }: { site: string; title: string; picture: string | null; big: boolean }) {
  if (big && picture) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', border: `2px solid ${C.line}`, borderRadius: 20, overflow: 'hidden', flex: 1 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={picture} alt="" width={1084} height={250} style={{ objectFit: 'cover' }} />
        <div style={{ display: 'flex', flexDirection: 'column', padding: '14px 22px' }}>
          <div style={{ ...oneLine, fontSize: 22, color: C.muted }}>{site}</div>
          <div style={{ ...oneLine, fontSize: 30, fontWeight: 700 }}>{title}</div>
        </div>
      </div>
    )
  }
  return (
    <div style={{ display: 'flex', border: `2px solid ${C.line}`, borderRadius: 20, overflow: 'hidden', height: 150 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {picture ? <img src={picture} alt="" width={220} height={150} style={{ objectFit: 'cover' }} /> : null}
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 24px', flex: 1, minWidth: 0 }}>
        <div style={{ ...oneLine, fontSize: 22, color: C.muted }}>{site}</div>
        <div style={{ ...clamp(2), fontSize: 28, fontWeight: 700, lineHeight: 1.25 }}>{title}</div>
      </div>
    </div>
  )
}

/** The site's shield (lucide's, as app/ui/icons.tsx draws it), for a moderator's label. */
const ShieldMark = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={C.accentStrong} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
  </svg>
)

/** The height of the band a moderator's label makes across a picture of a post. */
const NOTE_BAND_H = 84

/**
 * A moderator's label (ADR 0049) as one line across the picture, so a link shared
 * elsewhere says what the post itself says: "Unverified result: check INEC's IReV".
 */
export function NoteBand({ text, style }: { text: string; style?: CSSProperties }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        height: NOTE_BAND_H,
        padding: '0 28px',
        background: C.surface,
        color: C.ink,
        fontSize: 32,
        fontWeight: 700,
        ...style,
      }}
    >
      <ShieldMark size={40} />
      <div style={oneLine}>{text}</div>
    </div>
  )
}

/** A text post (with its poll, quote or link card): the words are the picture. */
export function TextPostCard(props: {
  wordmark: string
  avatar: string | null
  name: string
  handle: string
  when: string | null
  context: string[]
  text: string
  extra: ReactNode | null
  extraSize: 'none' | 'small' | 'large'
  /** A moderator's label on the post (ADR 0049): a band at the foot of the card. */
  note?: string | null
}) {
  const sized = props.extraSize === 'none' ? 'all' : props.extraSize === 'small' ? 'some' : 'little'
  // The band takes the room of a few lines of words.
  const room = props.note ? (sized === 'all' ? 'some' : 'little') : sized
  return (
    <CardFrame wordmark={props.wordmark}>
      <Byline avatar={props.avatar} name={props.name} handle={props.handle} when={props.when} />
      {props.context.length ? (
        <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
          {props.context.map((c) => (
            <Chip key={c}>{c}</Chip>
          ))}
        </div>
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: props.extraSize === 'none' ? 'center' : 'flex-start', gap: 22, marginTop: 24, minHeight: 0 }}>
        {props.text ? <PostWords text={props.text} room={room} /> : null}
        {props.extra}
      </div>
      {props.note ? <NoteBand text={props.note} style={{ marginTop: 20, borderRadius: 16, background: C.ground }} /> : null}
    </CardFrame>
  )
}

const PlayMark = () => (
  <div
    style={{
      position: 'absolute',
      left: W / 2 - 72,
      top: H / 2 - 72,
      width: 144,
      height: 144,
      borderRadius: 144,
      background: C.accent,
      border: '6px solid #ffffff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    }}
  >
    <svg width="64" height="64" viewBox="0 0 24 24" style={{ marginLeft: 8 }}>
      <path d="M6 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L7.5 3.64A1 1 0 0 0 6 4.5z" fill="#ffffff" />
    </svg>
  </div>
)

/** A white label on the picture: the video's length, "GIF", how many photos. */
const Label = ({ children, style }: { children: ReactNode; style: CSSProperties }) => (
  <div
    style={{
      position: 'absolute',
      display: 'flex',
      alignItems: 'center',
      gap: 12,
      background: C.surface,
      color: C.ink,
      borderRadius: 12,
      padding: '8px 16px',
      fontSize: 26,
      fontWeight: 700,
      ...style,
    }}
  >
    {children}
  </div>
)

export type Tile = { src: string; width: number; height: number }

/**
 * A post's pictures or video, filling the picture as X draws its own: one picture
 * whole on its blurred self, two to four in a grid, a video's frame with a play mark.
 */
export function MediaPostCard(props: {
  tiles: Tile[]
  backdrop: string | null
  video: { duration: string } | null
  /** "GIF", "GIF via GIPHY": top left, where a video's length goes. */
  label: string | null
  author: { avatar: string | null; name: string }
  /** A moderator's label on the post (ADR 0049): a band across the foot of the picture. */
  note?: string | null
}) {
  const foot = props.note ? NOTE_BAND_H : 0
  const [a, b, c, d] = props.tiles
  const gap = 8
  const half = (W - gap) / 2
  const halfH = (H - gap) / 2
  const img = (t: Tile, w: number, h: number, key: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img key={key} src={t.src} alt="" width={w} height={h} style={{ objectFit: 'cover' }} />
  )
  let body: ReactNode
  if (props.tiles.length <= 1 && a) {
    body = (
      <div style={{ display: 'flex', width: W, height: H, alignItems: 'center', justifyContent: 'center' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {props.backdrop ? <img src={props.backdrop} alt="" width={W} height={H} style={{ position: 'absolute', left: 0, top: 0 }} /> : null}
        {img(a, a.width, a.height, 'a')}
      </div>
    )
  } else if (props.tiles.length === 2) {
    body = (
      <div style={{ display: 'flex', gap }}>
        {img(a!, half, H, 'a')}
        {img(b!, half, H, 'b')}
      </div>
    )
  } else if (props.tiles.length === 3) {
    body = (
      <div style={{ display: 'flex', gap }}>
        {img(a!, half, H, 'a')}
        <div style={{ display: 'flex', flexDirection: 'column', gap }}>
          {img(b!, half, halfH, 'b')}
          {img(c!, half, halfH, 'c')}
        </div>
      </div>
    )
  } else {
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', gap }}>
        <div style={{ display: 'flex', gap }}>
          {img(a!, half, halfH, 'a')}
          {img(b!, half, halfH, 'b')}
        </div>
        <div style={{ display: 'flex', gap }}>
          {img(c!, half, halfH, 'c')}
          {img(d!, half, halfH, 'd')}
        </div>
      </div>
    )
  }
  return (
    <div style={{ width: W, height: H, display: 'flex', position: 'relative', background: C.ink, fontFamily: 'Plus Jakarta Sans', overflow: 'hidden' }}>
      {body}
      {props.video ? <PlayMark /> : null}
      {props.video ? <Label style={{ left: 28, top: 28 }}>{props.video.duration}</Label> : null}
      {props.label && !props.video ? <Label style={{ left: 28, top: 28 }}>{props.label}</Label> : null}
      <Label style={{ right: 28, bottom: 28 + foot, padding: '8px 18px 8px 8px' }}>
        <Avatar src={props.author.avatar} name={props.author.name} size={44} />
        <div style={{ ...oneLine, maxWidth: 420 }}>{props.author.name}</div>
      </Label>
      {props.note ? <NoteBand text={props.note} style={{ position: 'absolute', left: 0, bottom: 0, width: W }} /> : null}
    </div>
  )
}

/** A member's profile: photo, name, badges, bio and counts. */
export function ProfileCard(props: {
  wordmark: string
  avatar: string | null
  name: string
  handle: string
  badges: string[]
  bio: string
  counts: { n: string; label: string }[]
  joined: string
}) {
  return (
    <CardFrame wordmark={props.wordmark}>
      <div style={{ display: 'flex', flex: 1, alignItems: 'center', gap: 48 }}>
        <Avatar src={props.avatar} name={props.name} size={230} />
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, gap: 10 }}>
          <div style={{ ...clamp(2), fontSize: 58, fontWeight: 700, lineHeight: 1.2, paddingRight: 120 }}>{props.name}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            {props.name !== `@${props.handle}` ? <div style={{ display: 'flex', fontSize: 32, color: C.muted }}>{`@${props.handle}`}</div> : null}
            {props.badges.map((b) => (
              <Chip key={b}>{b}</Chip>
            ))}
          </div>
          {props.bio ? <div style={{ ...clamp(3), fontSize: 30, lineHeight: 1.35, marginTop: 8 }}>{props.bio}</div> : null}
          <div style={{ display: 'flex', gap: 30, fontSize: 28, marginTop: 14, color: C.muted }}>
            {props.counts.map((c) => (
              <div key={c.label} style={{ display: 'flex', gap: 8 }}>
                <span style={{ color: C.ink, fontWeight: 700 }}>{c.n}</span>
                <span>{c.label}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', fontSize: 24, color: C.muted }}>{props.joined}</div>
        </div>
      </div>
    </CardFrame>
  )
}

/** A community: its photo (or first letter), name, members and description. */
export function CommunityCard(props: { wordmark: string; photo: string | null; name: string; members: string; description: string }) {
  const letter = [...props.name][0]?.toUpperCase() ?? 'C'
  return (
    <CardFrame wordmark={props.wordmark}>
      <div style={{ display: 'flex', flex: 1, alignItems: 'center', gap: 48 }}>
        {props.photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={props.photo} alt="" width={230} height={230} style={{ borderRadius: 24, objectFit: 'cover' }} />
        ) : (
          <div style={{ width: 230, height: 230, borderRadius: 24, background: C.accentSoft, color: C.accentStrong, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 110, fontWeight: 700 }}>
            {letter}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, gap: 12 }}>
          <div style={{ display: 'flex' }}>
            <Chip>Community</Chip>
          </div>
          <div style={{ ...clamp(2), fontSize: 60, fontWeight: 700, lineHeight: 1.2, paddingRight: 100 }}>{props.name}</div>
          <div style={{ display: 'flex', fontSize: 30, color: C.muted }}>{props.members}</div>
          {props.description ? <div style={{ ...clamp(3), fontSize: 30, lineHeight: 1.35, marginTop: 6 }}>{props.description}</div> : null}
        </div>
      </div>
    </CardFrame>
  )
}

/** One of the site's own pages: what it is, in words, under the wordmark. */
export function PageCard({ wordmark, eyebrow, title, line }: { wordmark: string; eyebrow: string; title: string; line: string }) {
  return (
    <div style={{ width: W, height: H, display: 'flex', background: C.ground, padding: 36, fontFamily: 'Plus Jakarta Sans', color: C.ink }}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, background: C.surface, border: `2px solid ${C.line}`, borderRadius: 24, padding: '52px 64px' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={wordmark} alt="" height={64} width={192} />
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'flex-end', gap: 20 }}>
          <div style={{ display: 'flex' }}>
            <Chip>{eyebrow}</Chip>
          </div>
          <div style={{ ...clamp(2), fontSize: 60, fontWeight: 700, lineHeight: 1.2 }}>{title}</div>
          <div style={{ ...clamp(3), fontSize: 30, lineHeight: 1.4, color: C.muted }}>{line}</div>
        </div>
      </div>
    </div>
  )
}
