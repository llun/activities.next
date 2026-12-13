'use client'

import { FC, ReactNode } from 'react'

import { useHasHydrated } from '@/lib/hooks/useHasHydrated'
import { cn } from '@/lib/utils'
import {
  type DateInput,
  formatDate,
  formatDateTime,
  formatDateWithWeekday,
  formatMonthYear,
  toDateTimeAttribute
} from '@/lib/utils/formatDate'

const FORMATS = {
  date: formatDate,
  weekdayDate: formatDateWithWeekday,
  dateTime: formatDateTime,
  monthYear: formatMonthYear
} as const

export type FormattedTimeFormat = keyof typeof FORMATS

const formatTime = (
  value: DateInput,
  format: FormattedTimeFormat,
  timeZone?: string
) => FORMATS[format](value, { timeZone })

/**
 * Reads `timeZone` once hydrated; until then (the server render and the
 * hydrating one) UTC, the only zone both sides know, so there is no hydration
 * mismatch. Pass `'UTC'` for a calendar day stored as UTC midnight, which is
 * never moved to the viewer's zone.
 */
export const useDisplayTimeZone = (timeZone?: string) => {
  const hasHydrated = useHasHydrated()
  return timeZone ?? (hasHydrated ? undefined : 'UTC')
}

interface Props {
  /** Epoch ms or an ISO string (never a `Date` from a Server Component). */
  value: number | string
  /** Which of the `lib/utils/formatDate` formats to print. Default `date`. */
  format?: FormattedTimeFormat
  /**
   * The zone to read the date in. Omitted: the viewer's own zone, after
   * hydration (UTC before it).
   */
  timeZone?: string
  /**
   * Text to show instead of the formatted date (a relative "2h"); the
   * formatted date then becomes the element's `title`.
   */
  children?: ReactNode
  className?: string
}

/**
 * A date or time as a `<time dateTime>` in the mono figures the design gives
 * dates (see "Radii" under Surfaces in docs/architecture.md), written in one of
 * the app's fixed formats. Usable from Server Components: pass epoch ms.
 */
export const FormattedTime: FC<Props> = ({
  value,
  format = 'date',
  timeZone,
  children,
  className
}) => {
  const zone = useDisplayTimeZone(timeZone)
  const text = formatTime(value, format, zone)
  return (
    <time
      // An unreadable value prints "—" and carries no `dateTime`, which would
      // not be a valid one.
      dateTime={toDateTimeAttribute(value) || undefined}
      title={children === undefined ? undefined : text}
      className={cn('font-mono tabular-nums', className)}
    >
      {children === undefined ? text : children}
    </time>
  )
}
