import { Check } from 'lucide-react'
import { FC } from 'react'

import { cn } from '@/lib/utils'

interface Props {
  /** From `getPlanIncluded`. */
  lines: string[]
  className?: string
}

/** What a plan gives, under its price on the front page and at sign-up. */
export const PlanIncludedList: FC<Props> = ({ lines, className }) =>
  lines.length > 0 ? (
    <ul
      aria-label="What your plan includes"
      className={cn('space-y-2 text-sm', className)}
    >
      {lines.map((line) => (
        <li key={line} className="flex items-start gap-2.5">
          <Check
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-primary"
          />
          {line}
        </li>
      ))}
    </ul>
  ) : null
