import type { FC, ReactNode } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'

interface Props {
  /** What to do about it. */
  children: ReactNode
  onClose: () => void
  /** Where it sits. */
  className?: string
}

/** Says that what was pressed could not load; see `useLoadOnPress`. */
export const LoadFailedAlert: FC<Props> = ({
  children,
  onClose,
  className
}) => (
  <Alert
    title="Couldn't load"
    className={className}
    action={
      <Button type="button" variant="outline" size="sm" onClick={onClose}>
        Close
      </Button>
    }
  >
    {children}
  </Alert>
)
