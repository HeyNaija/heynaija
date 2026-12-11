import { connection } from 'next/server'
import type { CommunityDetail } from '@/lib/api'
import { excerpt } from '@/lib/previews'
import { cover, ownPicture, wordmark } from '@/lib/preview-cards/assets'
import { asVisitor } from '@/lib/visitor-api'
import { CommunityCard } from '@/lib/preview-cards/cards'
import { fileStem, noPicture, previewJpeg } from '@/lib/preview-cards/render'

const KEEP_SECONDS = 60

/**
 * The picture a link to a community shows (/preview/c/<slug>.jpg): its photo, name,
 * members and description, as a visitor sees it. The API does not show a community
 * marked sensitive to visitors, so it has no picture; were that to change, the
 * picture would show its first letter instead of its photo.
 */
export async function GET(_request: Request, { params }: RouteContext<'/preview/c/[file]'>) {
  await connection()
  const slug = fileStem((await params).file)
  if (!slug || !/^[a-z0-9-]{1,60}$/.test(slug)) return noPicture()
  const community = await asVisitor<CommunityDetail>(`/v1/communities/${encodeURIComponent(slug)}`)
  if (!community) return noPicture()

  const photo = community.photo && !community.sensitive ? await ownPicture(`${community.photo}/256.webp`) : null
  const members = `${community.memberCount.toLocaleString('en-NG')} ${community.memberCount === 1 ? 'member' : 'members'}`
  return previewJpeg(
    <CommunityCard
      wordmark={await wordmark()}
      photo={photo ? await cover(photo, 460, 460) : null}
      name={community.name}
      members={community.sensitive ? `${members} · Sensitive community` : members}
      description={excerpt(community.description, 170)}
    />,
    KEEP_SECONDS,
  )
}
