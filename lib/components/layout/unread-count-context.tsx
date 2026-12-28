'use client'

import {
  FC,
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useState
} from 'react'

import { onConnectionRestored } from '@/lib/client/connection'

const UnreadCountContext = createContext<number | null>(null)

interface Props {
  actorId: string
  /** The unread count the server rendered with this page. */
  count: number
  /** When it did: a new value means a new count, even an equal one. */
  renderedAt: number
  children: ReactNode
}

/**
 * The unread notification count every navigation surface shows (the sidebar,
 * the tablet rail and the phone drawer), kept fresh by one poller per page
 * (`startUnreadCountPoller`).
 *
 * The newest server render always wins: a fetched count belongs to the render
 * it was asked under, so when the Notifications page marks rows read and calls
 * `router.refresh()`, the lower count that comes back replaces it, and a
 * request that was already on its way cannot raise it again.
 */
export const UnreadCountProvider: FC<Props> = ({
  actorId,
  count,
  renderedAt,
  children
}) => {
  const [fetched, setFetched] = useState<{
    count: number
    actorId: string
    renderedAt: number
  } | null>(null)

  useEffect(() => {
    let stopped = false
    let stop = () => {}
    // Loaded after mount to stay out of the first-load JavaScript. A load that
    // fails (an app opened offline) is tried again when the connection is back.
    const start = () =>
      import('@/lib/client/unreadCountPoller')
        .then(({ startUnreadCountPoller }) => {
          if (stopped) return
          stop = startUnreadCountPoller({
            actorId,
            onCount: (fresh) =>
              setFetched({ count: fresh, actorId, renderedAt })
          })
        })
        .catch(() => {
          if (stopped) return
          stop = onConnectionRestored(() => {
            stop()
            void start()
          })
        })
    void start()
    return () => {
      stopped = true
      stop()
    }
  }, [actorId, renderedAt])

  const isCurrent =
    fetched?.renderedAt === renderedAt && fetched.actorId === actorId
  return (
    <UnreadCountContext.Provider value={isCurrent ? fetched.count : count}>
      {children}
    </UnreadCountContext.Provider>
  )
}

/** The live count, or `rendered` outside a provider. */
export const useUnreadCount = (rendered: number): number =>
  useContext(UnreadCountContext) ?? rendered
