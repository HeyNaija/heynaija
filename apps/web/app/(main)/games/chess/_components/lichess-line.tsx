import Link from 'next/link'
import { ShowGamesButton } from '@/app/ui/games-on-profile'
import { getChessMember } from '@/lib/api'

const SHOWN = [
  ['blitz', 'Blitz'],
  ['rapid', 'Rapid'],
  ['classical', 'Classical'],
  ['correspondence', 'Correspondence'],
] as const

const challengeHref = (handle: string) => `/games/chess?opponent=${encodeURIComponent(handle)}#chess-challenge`

/**
 * A member's Lichess account on their profile (docs/adr/0028): the username, the
 * ratings they have, and a way to challenge them. Nothing at all when they have
 * not connected one, or the viewer cannot see them. While they keep their games
 * off their profile, others get only the way to challenge them, and they see
 * their own line with Show them.
 */
export async function LichessLine({ handle }: { handle: string }) {
  const account = await getChessMember(handle).catch(() => null)
  if (!account) return null
  if (!('username' in account)) {
    return (
      <p className="mt-2 text-xs">
        <Link href={challengeHref(handle)} className="font-semibold text-accent-strong hover:underline">
          Challenge to chess
        </Link>
      </p>
    )
  }
  const ratings = SHOWN.filter(([speed]) => account.ratings[speed]).map(([speed, name]) => `${name} ${account.ratings[speed]!.rating}`)
  return (
    <div className="mt-2 text-xs text-muted">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          Lichess{' '}
          <a href={account.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent-strong hover:underline">
            {account.username}
          </a>
        </span>
        {ratings.map((r) => (
          <span key={r}>· {r}</span>
        ))}
        {account.playing ? (
          <Link href={`/games/chess/games/${account.playing.id}`} className="font-semibold text-accent-strong hover:underline">
            · Playing now: watch
          </Link>
        ) : null}
        {account.canChallenge ? (
          <Link href={challengeHref(handle)} className="font-semibold text-accent-strong hover:underline">
            · Challenge to chess
          </Link>
        ) : null}
      </p>
      {/* Only the member gets their line with shown off: everyone else gets the Challenge above, or nothing. */}
      {/* A div, not a p: Show them is a form. */}
      {account.shown ? null : (
        <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-1">
          <span>Your games are hidden from your profile.</span>
          <ShowGamesButton />
        </div>
      )}
    </div>
  )
}
