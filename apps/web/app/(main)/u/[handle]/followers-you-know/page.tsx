import type { Metadata } from 'next'
import { ListPage, listMetadata } from '../_lists/list-page'

type Props = PageProps<'/u/[handle]/followers-you-know'>

export const generateMetadata = ({ params }: Props): Promise<Metadata> => listMetadata(params, 'known')

export default function KnownFollowersPage({ params, searchParams }: Props) {
  return <ListPage params={params} searchParams={searchParams} list="known" />
}
