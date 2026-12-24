import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { NotificationSettings } from '@/lib/components/settings/NotificationSettings'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { NotificationType } from '@/lib/types/database/operations'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Notifications'
}

type NotificationTypeRow = {
  key: NotificationType
  label: string
  description: string
}

const notificationTypes: NotificationTypeRow[] = [
  {
    key: 'follow_request',
    label: 'Follow requests',
    description: 'Someone requests to follow you.'
  },
  {
    key: 'follow',
    label: 'New followers',
    description: 'Someone follows you.'
  },
  {
    key: 'like',
    label: 'Likes',
    description: 'Someone likes your post.'
  },
  {
    key: 'mention',
    label: 'Mentions',
    description: 'Someone mentions you in their post.'
  },
  {
    key: 'reply',
    label: 'Replies',
    description: 'Someone replies to your post.'
  },
  {
    key: 'reblog',
    label: 'Reposts',
    description: 'Someone reposts your post.'
  },
  {
    key: 'emoji_reaction',
    label: 'Reactions',
    description: 'Someone reacts to your post with an emoji.'
  },
  {
    key: 'status',
    label: 'New posts',
    description: 'Someone you turned on post alerts for has posted.'
  },
  {
    key: 'poll',
    label: 'Polls ended',
    description: 'A poll you voted in or created has closed.'
  },
  {
    key: 'update',
    label: 'Edits',
    description: 'A post you reposted was edited.'
  },
  {
    key: 'activity_import',
    label: 'Fitness activity imported',
    // Provider-agnostic: this fires for any background import, not just Strava.
    description: 'A fitness activity has been imported and is ready to view.'
  },
  {
    key: 'gear_service_due',
    label: 'Gear service reminders',
    description:
      'A bike component or pair of shoes has passed the distance you set.'
  },
  {
    key: 'bluesky_reply_failed',
    label: 'Bluesky replies not posted',
    description: 'Bluesky did not accept a reply you wrote here.'
  },
  {
    key: 'bluesky_edit_not_shown',
    label: 'Bluesky kept an earlier version',
    description: "When Bluesky doesn't show an edit of a post you cross-posted."
  }
]

// Shown only to admins, who are the only ones it is sent to.
const adminNotificationTypes: NotificationTypeRow[] = [
  {
    key: 'admin_report',
    label: 'New reports',
    description: 'Someone filed a report. Admins only.'
  }
]

interface PageProps {
  searchParams: Promise<{ actorId?: string }>
}

const Page = async ({ searchParams }: PageProps) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  // Get all actors for this account
  const actors = await database.getActorsForAccount({
    accountId: actor.account.id
  })

  // Determine which actor's settings to display
  const params = await searchParams
  const selectedActorId = params.actorId || actor.id
  const selectedActor = actors.find((a) => a.id === selectedActorId) || actor

  // Get current notification settings
  const settings = await database.getActorSettings({
    actorId: selectedActor.id
  })
  const emailNotifications = settings?.emailNotifications || {}
  const pushNotifications = settings?.pushNotifications || {}

  return (
    // The page's root stays outside the key, so another choice does not settle
    // the page in again (see `[data-page-slot]` in globals.css).
    <div>
      <NotificationSettings
        key={selectedActor.id}
        actorId={selectedActor.id}
        accountEmail={actor.account.email}
        // NotificationSettings is a Client Component, so its props are
        // serialized to the browser. Pass only what the actor selector renders:
        // the stored Actor carries its signing privateKey and its Account
        // (password hash, verification codes).
        actors={actors.map((item) => ({
          id: item.id,
          username: item.username,
          domain: item.domain,
          name: item.name
        }))}
        emailNotifications={emailNotifications}
        pushNotifications={pushNotifications}
        notificationTypes={
          actor.account.role === 'admin'
            ? [...notificationTypes, ...adminNotificationTypes]
            : notificationTypes
        }
      />
    </div>
  )
}

export default Page
