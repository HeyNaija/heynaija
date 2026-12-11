import type { Metadata } from 'next'
import { ListPage, listMetadata } from '../_lists/list-page'

type Props = PageProps<'/u/[handle]/followers'>

export const generateMetadata = ({ params }: Props): Promise<Metadata> => listMetadata(params, 'followers')

export default function FollowersPage({ params, searchParams }: Props) {
  return <ListPage params={params} searchParams={searchParams} list="followers" />
}
