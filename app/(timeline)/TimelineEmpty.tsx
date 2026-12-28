import { Home } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'

interface Props {
  /** The viewer follows someone already, so the wait is for their posts. */
  isFollowing: boolean
}

/** What an empty Timeline says once there is no Get started list to show. */
export const TimelineEmpty: FC<Props> = ({ isFollowing }) => (
  <EmptyState
    icon={Home}
    titleAs="h2"
    title="Your timeline is empty"
    action={
      <Button asChild variant="outline" size="sm">
        <Link href="/explore?tab=people">Find people to follow</Link>
      </Button>
    }
  >
    {isFollowing
      ? 'New posts from the people you follow show up here.'
      : 'Follow some people to see their posts here.'}
  </EmptyState>
)
