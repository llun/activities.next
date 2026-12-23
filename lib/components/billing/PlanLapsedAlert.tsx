import { FC, ReactNode } from 'react'

import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import {
  type BillingAccess,
  getLapseDates
} from '@/lib/services/billing/access'

interface Props {
  access: BillingAccess
  lapsedAt: number
  /** The way to pay. */
  action: ReactNode
}

/** Says that the plan stopped, what that means now, and what comes next. */
export const PlanLapsedAlert: FC<Props> = ({ access, lapsedAt, action }) => {
  const { readOnlyAt, deleteAt } = getLapseDates(lapsedAt)
  const deleteDay = <FormattedTime value={deleteAt} />
  return (
    <Alert
      tone="warning"
      live={false}
      title={
        <>
          Your plan ended on <FormattedTime value={lapsedAt} />
        </>
      }
      action={action}
    >
      {access === 'grace' ? (
        <>
          You can post as usual until <FormattedTime value={readOnlyAt} />.
          After that your account is read-only, and on {deleteDay} it is
          deleted.
        </>
      ) : access === 'read_only' ? (
        <>
          Your account is read-only: you can&apos;t post until you pay again. On{' '}
          {deleteDay} it is deleted.
        </>
      ) : access === 'frozen' ? (
        <>
          Your account is paused until you pay again. On {deleteDay} it is
          deleted.
        </>
      ) : (
        'Your account is about to be deleted. Pay now to keep it.'
      )}
    </Alert>
  )
}
