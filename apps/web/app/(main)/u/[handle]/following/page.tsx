import type { Metadata } from 'next'
import { ListPage, listMetadata } from '../_lists/list-page'

type Props = PageProps<'/u/[handle]/following'>

export const generateMetadata = ({ params }: Props): Promise<Metadata> => listMetadata(params, 'following')

export default function FollowingPage({ params, searchParams }: Props) {
  return <ListPage params={params} searchParams={searchParams} list="following" />
}
