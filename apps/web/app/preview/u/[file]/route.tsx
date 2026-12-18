import { connection } from 'next/server'
import type { Profile } from '@/lib/api'
import { officialAccountLabel } from '@/lib/automated'
import { excerpt, memberName } from '@/lib/previews'
import { cover, ownPicture, wordmark } from '@/lib/preview-cards/assets'
import { asVisitor } from '@/lib/visitor-api'
import { ProfileCard } from '@/lib/preview-cards/cards'
import { fileStem, noPicture, previewJpeg } from '@/lib/preview-cards/render'

/** A minute, as for posts: a member who goes, or changes their photo, stops showing within one. */
const KEEP_SECONDS = 60

const count = (n: number) => n.toLocaleString('en-NG')

/**
 * The picture a link to a profile shows (/preview/u/<handle>.jpg): photo, name,
 * badges, bio and counts, as a visitor sees the profile. A handle that is gone,
 * moved or not shown to visitors has no picture.
 */
export async function GET(_request: Request, { params }: RouteContext<'/preview/u/[file]'>) {
  await connection()
  const handle = fileStem((await params).file)
  if (!handle || !/^[A-Za-z0-9_]{1,30}$/.test(handle)) return noPicture()
  const profile = await asVisitor<Profile>(`/v1/members/${encodeURIComponent(handle)}`)
  if (!profile || !('handle' in profile)) return noPicture()

  const photo = profile.avatar ? await ownPicture(`${profile.avatar}/256.webp`) : null
  const badges = [
    ...(profile.founderBadge ? ['Founder'] : []),
    ...(profile.identityBadge ? ['NIN verified'] : []),
    ...(profile.automatedBadge ? [officialAccountLabel(profile.handle)] : []),
  ]
  const joined = new Intl.DateTimeFormat('en-NG', { month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }).format(new Date(profile.joinedAt))
  return previewJpeg(
    <ProfileCard
      wordmark={await wordmark()}
      avatar={photo ? await cover(photo, 460, 460) : null}
      name={memberName(profile.displayName, profile.handle)}
      handle={profile.handle}
      badges={badges}
      bio={excerpt(profile.bio, 170)}
      counts={[
        { n: count(profile.postCount), label: profile.postCount === 1 ? 'post' : 'posts' },
        { n: count(profile.followerCount), label: profile.followerCount === 1 ? 'follower' : 'followers' },
        { n: count(profile.followingCount), label: 'following' },
      ]}
      joined={`Joined ${joined}`}
    />,
    KEEP_SECONDS,
  )
}
