/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'
import { FC } from 'react'

import {
  NotificationFailureAlert,
  NotificationFailuresProvider,
  useReportNotificationFailure
} from './NotificationFailures'

let report: ReturnType<typeof useReportNotificationFailure> = () => {}
const Reporter: FC = () => {
  report = useReportNotificationFailure()
  return null
}

const renderAlert = () =>
  render(
    <NotificationFailuresProvider>
      <Reporter />
      <NotificationFailureAlert />
    </NotificationFailuresProvider>
  )

describe('NotificationFailures', () => {
  it('clears a failure only for the action that reported it', () => {
    renderAlert()
    act(() => report('mark-read', { message: 'Marking failed.' }))
    expect(screen.getByText('Marking failed.')).toBeInTheDocument()

    // Another action starting (or succeeding) leaves it in place.
    act(() => report('follow-back:1', null))
    expect(screen.getByText('Marking failed.')).toBeInTheDocument()

    // A newer failure replaces it, and the earlier reporter's success does
    // not take the newer one away.
    act(() => report('follow-back:1', { message: 'Follow back failed.' }))
    act(() => report('mark-read', null))
    expect(screen.getByText('Follow back failed.')).toBeInTheDocument()

    act(() => report('follow-back:1', null))
    expect(screen.queryByText('Follow back failed.')).not.toBeInTheDocument()
  })
})
