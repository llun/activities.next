'use client'

import {
  FC,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState
} from 'react'

import { Alert } from '@/lib/components/surface/Alert'

export interface NotificationFailure {
  /** Who reported it (`mark-read`, `follow-back:<id>`): only they clear it. */
  key: string
  /** What failed, as the Alert's title: "Couldn't follow back @ada." */
  message: string
  /** Repeats the request; the Alert then offers Retry. */
  onRetry?: () => void
}

interface NotificationFailuresValue {
  failure: NotificationFailure | null
  /**
   * Says `key`'s failure (replacing any shown), or with `null` clears it, but
   * only while the failure shown is `key`'s own: one action's success or new
   * attempt never hides another's failure.
   */
  report: (
    key: string,
    failure: Omit<NotificationFailure, 'key'> | null
  ) => void
}

const NotificationFailuresContext =
  createContext<NotificationFailuresValue | null>(null)

/**
 * The Notifications page shows its failures (a row's Follow back or Approve,
 * marking rows read, Mark all read) as one page-level `Alert` above the list
 * rather than a red line in each row or beside the header button. The page
 * wraps its header and list in this; a nested provider (the list's own, for
 * when it renders alone) defers to the outer one.
 */
export const NotificationFailuresProvider: FC<{ children: ReactNode }> = ({
  children
}) => {
  const outer = useContext(NotificationFailuresContext)
  const [failure, setFailure] = useState<NotificationFailure | null>(null)
  const report = useCallback(
    (key: string, next: Omit<NotificationFailure, 'key'> | null) =>
      setFailure((current) => {
        if (next) return { ...next, key }
        return current?.key === key ? null : current
      }),
    []
  )
  const value = useMemo(() => ({ failure, report }), [failure, report])
  if (outer) return <>{children}</>
  return (
    <NotificationFailuresContext.Provider value={value}>
      {children}
    </NotificationFailuresContext.Provider>
  )
}

const noop = () => {}

export const useReportNotificationFailure = () =>
  useContext(NotificationFailuresContext)?.report ?? noop

/** The one Alert, above the list. Retry clears it before trying again. */
export const NotificationFailureAlert: FC = () => {
  const context = useContext(NotificationFailuresContext)
  const failure = context?.failure
  if (!context || !failure) return null
  const { key, onRetry } = failure
  return (
    <Alert
      title={failure.message}
      onRetry={
        onRetry
          ? () => {
              context.report(key, null)
              onRetry()
            }
          : undefined
      }
    />
  )
}
