/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import {
  type RidePhotoPlaceRow,
  type RidePhotoPlacesPanelData,
  getRidePhotoPlaces,
  saveRidePhotoPlaces
} from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { MAX_CLOCK_OFFSET_SECONDS } from '@/lib/fitness/photoPlacement'
import type { Attachment } from '@/lib/types/domain/attachment'

import {
  RidePhotoPlacesPanel,
  activityNoun,
  formatClockOffset
} from './RidePhotoPlacesPanel'

vi.mock('@/lib/client', async () => {
  const { ApiRequestError } =
    await vi.importActual<typeof import('@/lib/client/http')>(
      '@/lib/client/http'
    )
  return {
    ApiRequestError,
    getRidePhotoPlaces: vi.fn(),
    saveRidePhotoPlaces: vi.fn()
  }
})

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh })
}))

const mockGet = vi.mocked(getRidePhotoPlaces)
const mockSave = vi.mocked(saveRidePhotoPlaces)

const STATUS_ID = 'https://activities.local/users/athlete/statuses/ride-1'
// 09:49 on the viewer's clock (the test runs in UTC).
const TAKEN_AT = Date.UTC(2026, 11, 12, 9, 49)

const row = (
  id: string,
  placement: RidePhotoPlaceRow['placement'],
  takenAt = TAKEN_AT
): RidePhotoPlaceRow => ({
  mediaId: `media-${id}`,
  attachmentId: `attachment-${id}`,
  previewUrl: `https://activities.local/${id}.jpg`,
  takenAt,
  placement
})

const placed = (distanceMeters: number, hiddenByPrivacy = false) =>
  ({
    status: 'placed',
    latitude: 46.5,
    longitude: 6.6,
    distanceMeters,
    hiddenByPrivacy
  }) as const

const panelData = (
  overrides: Partial<RidePhotoPlacesPanelData> = {}
): RidePhotoPlacesPanelData => ({
  track: 'ready',
  clockOffsetSeconds: 3600,
  rememberedClockOffsetSeconds: null,
  suggestedClockOffsetSeconds: 3600,
  photos: [
    row('fox', placed(4100)),
    row('start', placed(150, true)),
    row('frog', { status: 'before' })
  ],
  ...overrides
})

const attachments = [
  { id: 'attachment-fox', name: 'A red fox' } as Attachment,
  { id: 'attachment-start', name: '' } as Attachment
]

const renderPanel = (routeReady = true) =>
  render(
    <RidePhotoPlacesPanel
      statusId={STATUS_ID}
      attachments={attachments}
      activityType="Ride"
      routeReady={routeReady}
    />
  )

const flush = () => act(async () => {})

describe('formatClockOffset', () => {
  it.each([
    [0, 'On time'],
    [20, 'On time'],
    [180, '3 min behind'],
    [-180, '3 min ahead'],
    [3600, '1 h behind'],
    [3660, '1 h 1 min behind'],
    [-7_500, '2 h 5 min ahead']
  ])('reads %i seconds as "%s"', (seconds, text) => {
    expect(formatClockOffset(seconds)).toBe(text)
  })
})

describe('activityNoun', () => {
  it.each([
    ['Ride', 'ride'],
    ['mountain_bike', 'ride'],
    ['Run', 'run'],
    ['Hike', 'walk'],
    ['Swim', 'swim'],
    ['Yoga', 'activity'],
    [undefined, 'activity']
  ])('calls %s a %s', (activityType, noun) => {
    expect(activityNoun(activityType)).toBe(noun)
  })
})

describe('RidePhotoPlacesPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    mockGet.mockReset()
    mockSave.mockReset()
    mockRefresh.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the route, then lists each photo where it lands', async () => {
    mockGet.mockResolvedValue(panelData())
    const { rerender } = renderPanel(false)
    await flush()
    expect(mockGet).not.toHaveBeenCalled()

    rerender(
      <RidePhotoPlacesPanel
        statusId={STATUS_ID}
        attachments={attachments}
        activityType="Ride"
        routeReady
      />
    )
    await flush()
    expect(mockGet).toHaveBeenCalledWith(STATUS_ID)
    expect(
      screen.getByRole('heading', { name: 'Place 3 photos on this ride' })
    ).toBeInTheDocument()
    // The suggested hour, said as such.
    expect(screen.getByText('1 h behind')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Suggested from the ride: the camera seems to keep local time.'
      )
    ).toBeInTheDocument()

    const rows = within(
      screen.getByRole('list', { name: 'Photos and where they land' })
    ).getAllByRole('listitem')
    // Each time is the camera's plus the clock offset.
    expect(rows[0]).toHaveTextContent('10:49')
    expect(rows[0]).toHaveTextContent('km 4.1')
    expect(rows[0]).toHaveTextContent('Placed')
    expect(within(rows[0]).getByRole('img')).toHaveAttribute('alt', 'A red fox')
    expect(rows[1]).toHaveTextContent('Placed, hidden in a privacy zone')
    expect(within(rows[1]).getByRole('img')).toHaveAttribute(
      'alt',
      'Photo from this activity'
    )
    expect(rows[2]).toHaveTextContent('Before the ride')
    expect(rows[2]).toHaveTextContent('Not placed, taken before the ride')
  })

  it("says when the clock is the camera's last value", async () => {
    mockGet.mockResolvedValue(
      panelData({
        clockOffsetSeconds: -120,
        rememberedClockOffsetSeconds: -120,
        suggestedClockOffsetSeconds: null
      })
    )
    renderPanel()
    await flush()
    expect(screen.getByText('2 min ahead')).toBeInTheDocument()
    expect(screen.getByText('Last used with this camera.')).toBeInTheDocument()
  })

  it('moves the photos a minute at a time and reads them once it settles', async () => {
    mockGet.mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()

    const later = screen.getByRole('button', {
      name: 'Move the photos 1 minute later'
    })
    fireEvent.click(later)
    fireEvent.click(later)
    expect(screen.getByText('1 h 2 min behind')).toBeInTheDocument()
    // The rows are still the last read's: no saving them at a clock they
    // were not placed at.
    expect(screen.getByRole('button', { name: 'Save places' })).toBeDisabled()
    expect(
      screen.getByRole('list', { name: 'Photos and where they land' })
    ).toHaveAttribute('aria-busy', 'true')

    mockGet.mockResolvedValueOnce(
      panelData({
        clockOffsetSeconds: 3720,
        photos: [row('fox', placed(4300))]
      })
    )
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(mockGet).toHaveBeenLastCalledWith(STATUS_ID, {
      clockOffsetSeconds: 3720
    })
    expect(screen.getByText('km 4.3')).toBeInTheDocument()
    expect(screen.getByText('10:51')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save places' })).toBeEnabled()

    fireEvent.click(
      screen.getByRole('button', { name: 'Move the photos 1 minute earlier' })
    )
    expect(screen.getByText('1 h 1 min behind')).toBeInTheDocument()
  })

  it('saves the photos shown at the clock shown, then shows the pins', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave.mockResolvedValue({
      placed: [row('fox', placed(4100)), row('start', placed(150, true))],
      skipped: [row('frog', { status: 'before' })]
    })
    renderPanel()
    await flush()

    const save = screen.getByRole('button', { name: 'Save places' })
    save.focus()
    fireEvent.click(save)
    await flush()

    expect(mockSave).toHaveBeenCalledWith(STATUS_ID, {
      clockOffsetSeconds: 3600,
      mediaIds: ['media-fox', 'media-start', 'media-frog']
    })
    expect(mockRefresh).toHaveBeenCalled()
    expect(screen.getByText('Placed 2 photos on this ride')).toBeInTheDocument()
    expect(
      screen.getByText(
        '1 is hidden in a privacy zone. The others have your default place precision, or their own if stricter. Their pins are on the map.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save places' })).toBeNull()
    // Focus stays where the panel was.
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Placed 2 photos on this ride.'
    )
    // The saved rows are not read again: the page reload shows the pins.
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('keeps Save focusable while it saves, and saves once', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave.mockReturnValue(new Promise(() => {}))
    renderPanel()
    await flush()

    const save = screen.getByRole('button', { name: 'Save places' })
    fireEvent.click(save)
    await flush()
    const busy = screen.getByRole('button', { name: 'Saving places…' })
    expect(busy).toBeEnabled()
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(busy)
    await flush()
    expect(mockSave).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'the route is not ready',
      new ApiRequestError('Conflict', 409),
      "The ride's route isn't ready yet. Try again in a moment."
    ],
    [
      'the post is gone',
      new ApiRequestError('Not Found', 404),
      'This post or its photos are no longer there. Reload the page.'
    ],
    [
      'the network fails',
      new Error('Failed to fetch'),
      'Check your connection and try again.'
    ]
  ])(
    'keeps the panel and says what to do when %s',
    async (_label, error, text) => {
      mockGet.mockResolvedValue(panelData())
      mockSave.mockRejectedValue(error)
      renderPanel()
      await flush()

      fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
      await flush()
      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent("Couldn't save the places")
      expect(alert).toHaveTextContent(text)
      expect(mockRefresh).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Save places' })).toBeEnabled()
    }
  )

  it('saves again from the failed save', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce({
        placed: [row('fox', placed(4100))],
        skipped: []
      })
    renderPanel()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
    await flush()
    const retry = within(screen.getByRole('alert')).getByRole('button', {
      name: 'Retry'
    })
    retry.focus()
    fireEvent.click(retry)
    await flush()
    expect(mockSave).toHaveBeenCalledTimes(2)
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByText('Placed 1 photo on this ride')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Each has your default place precision, or its own if stricter. Their pins are on the map.'
      )
    ).toBeInTheDocument()
  })

  it('says so when no photo landed on the save', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave.mockResolvedValue({
      placed: [],
      skipped: [row('fox', { status: 'unknown' })]
    })
    renderPanel()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
    await flush()
    const notice = screen.getByText('No photo landed on the ride')
    expect(notice.closest('[data-tone]')).toHaveAttribute('data-tone', 'info')
    expect(screen.getByRole('status')).toHaveTextContent(
      'No photo landed on the ride.'
    )
  })

  it('holds the clock while it saves', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave.mockReturnValue(new Promise(() => {}))
    renderPanel()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
    await flush()
    const later = screen.getByRole('button', {
      name: 'Move the photos 1 minute later'
    })
    expect(later).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(later)
    expect(screen.getByText('1 h behind')).toBeInTheDocument()
  })

  it('cannot save when no photo lands on the ride', async () => {
    mockGet.mockResolvedValue(
      panelData({ photos: [row('frog', { status: 'after' })] })
    )
    renderPanel()
    await flush()
    expect(
      screen.getByRole('heading', { name: 'Place 1 photo on this ride' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save places' })).toBeDisabled()
  })

  it('hides on Not now, keeping focus and saying so', async () => {
    mockGet.mockResolvedValue(panelData())
    renderPanel()
    await flush()
    const notNow = screen.getByRole('button', { name: 'Not now' })
    notNow.focus()
    fireEvent.click(notNow)
    expect(screen.queryByTestId('ride-photo-places')).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Placing photos is hidden until your next visit.'
    )
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('starts on time with no hint when the camera has no history', async () => {
    mockGet.mockResolvedValue(
      panelData({
        clockOffsetSeconds: 0,
        rememberedClockOffsetSeconds: null,
        suggestedClockOffsetSeconds: null
      })
    )
    renderPanel()
    await flush()
    expect(screen.getByText('On time')).toBeInTheDocument()
    expect(screen.queryByText('Last used with this camera.')).toBeNull()
    expect(screen.queryByText(/Suggested from the ride/)).toBeNull()
  })

  it("prefers the camera's last value to the suggested hour", async () => {
    mockGet.mockResolvedValue(
      panelData({
        clockOffsetSeconds: -120,
        rememberedClockOffsetSeconds: -120,
        suggestedClockOffsetSeconds: 3600
      })
    )
    renderPanel()
    await flush()
    expect(screen.getByText('Last used with this camera.')).toBeInTheDocument()
    expect(screen.queryByText(/Suggested from the ride/)).toBeNull()
  })

  it('lists the photos in the order they were taken, with every outcome', async () => {
    mockGet.mockResolvedValue(
      panelData({
        photos: [
          row('late', { status: 'after' }, TAKEN_AT + 120_000),
          row('none', { status: 'unknown' }, TAKEN_AT + 60_000),
          row('early', { ...placed(0), distanceMeters: null }, TAKEN_AT)
        ]
      })
    )
    renderPanel()
    await flush()
    const rows = within(
      screen.getByRole('list', { name: 'Photos and where they land' })
    ).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('On the ride')
    expect(rows[0]).toHaveTextContent('Placed')
    expect(rows[1]).toHaveTextContent('—')
    expect(rows[1]).toHaveTextContent('Not placed')
    expect(rows[2]).toHaveTextContent('After the ride')
    expect(rows[2]).toHaveTextContent('Not placed, taken after the ride')
    expect(within(rows[0]).getByText('10:49')).toHaveAttribute(
      'dateTime',
      new Date(TAKEN_AT + 3_600_000).toISOString()
    )
  })

  it('stops at the largest clock shift', async () => {
    mockGet.mockResolvedValue(
      panelData({ clockOffsetSeconds: MAX_CLOCK_OFFSET_SECONDS })
    )
    renderPanel()
    await flush()
    expect(screen.getByText('48 h behind')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Move the photos 1 minute later' })
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Move the photos 1 minute earlier' })
    ).toBeEnabled()
  })

  it('shows only the last clock when reads come back out of order', async () => {
    mockGet.mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()

    let resolveFirst: (data: RidePhotoPlacesPanelData) => void = () => {}
    mockGet.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve
      })
    )
    const later = screen.getByRole('button', {
      name: 'Move the photos 1 minute later'
    })
    fireEvent.click(later)
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    mockGet.mockResolvedValueOnce(
      panelData({
        clockOffsetSeconds: 3720,
        photos: [row('fox', placed(4300))]
      })
    )
    fireEvent.click(later)
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    expect(screen.getByText('km 4.3')).toBeInTheDocument()

    // The first read lands late, for a clock no longer shown.
    resolveFirst(
      panelData({
        clockOffsetSeconds: 3660,
        photos: [row('fox', placed(4200))]
      })
    )
    await flush()
    expect(screen.getByText('km 4.3')).toBeInTheDocument()
    expect(screen.queryByText('km 4.2')).toBeNull()
    expect(screen.getByText('1 h 2 min behind')).toBeInTheDocument()
  })

  it('keeps the clock when moving the photos fails, and reads again on Retry', async () => {
    mockGet.mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()

    mockGet.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(
      screen.getByRole('button', { name: 'Move the photos 1 minute later' })
    )
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent("Couldn't move the photos along the ride")
    expect(screen.getByText('1 h 1 min behind')).toBeInTheDocument()
    expect(
      screen.getByRole('list', { name: 'Photos and where they land' })
    ).toHaveAttribute('aria-busy', 'false')

    let resolveRetry: (data: RidePhotoPlacesPanelData) => void = () => {}
    mockGet.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRetry = resolve
      })
    )
    const retry = within(alert).getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    // While it reads, the old failure is gone and the list says it is busy.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('ride-photo-places'))
    expect(
      screen.getByRole('list', { name: 'Photos and where they land' })
    ).toHaveAttribute('aria-busy', 'true')
    resolveRetry(
      panelData({
        clockOffsetSeconds: 3660,
        photos: [row('fox', placed(4200))]
      })
    )
    await flush()
    expect(mockGet).toHaveBeenLastCalledWith(STATUS_ID, {
      clockOffsetSeconds: 3660
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('km 4.2')).toBeInTheDocument()
    expect(screen.getByText('1 h 1 min behind')).toBeInTheDocument()
  })

  it('asks once more while the route data is not cached yet', async () => {
    mockGet
      .mockResolvedValueOnce(panelData({ track: 'not_ready', photos: [] }))
      .mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()
    expect(screen.queryByTestId('ride-photo-places')).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    await flush()
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('ride-photo-places')).toBeInTheDocument()
  })

  it('drops a failed move once the clock is back where the rows were read', async () => {
    mockGet.mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()

    mockGet.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(
      screen.getByRole('button', { name: 'Move the photos 1 minute later' })
    )
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    expect(screen.getByRole('alert')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Move the photos 1 minute earlier' })
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save places' })).toBeEnabled()
  })

  it('keeps the clock when the route reloads', async () => {
    mockGet.mockResolvedValueOnce(panelData())
    const { rerender } = renderPanel()
    await flush()
    mockGet.mockResolvedValueOnce(
      panelData({
        clockOffsetSeconds: 3660,
        photos: [row('fox', placed(4200))]
      })
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Move the photos 1 minute later' })
    )
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()

    // Another recording picked: the route loads again.
    for (const routeReady of [false, true]) {
      rerender(
        <RidePhotoPlacesPanel
          statusId={STATUS_ID}
          attachments={attachments}
          activityType="Ride"
          routeReady={routeReady}
        />
      )
      await flush()
    }
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(screen.getByText('1 h 1 min behind')).toBeInTheDocument()
    expect(screen.getByText('km 4.2')).toBeInTheDocument()
  })

  it('gives up after asking once more', async () => {
    mockGet.mockResolvedValue(panelData({ track: 'not_ready', photos: [] }))
    const { container } = renderPanel()
    await flush()
    for (let wait = 0; wait < 3; wait += 1) {
      await act(async () => {
        vi.advanceTimersByTime(3_000)
      })
      await flush()
    }
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(container).toBeEmptyDOMElement()
  })

  it('reads again when the route loads after it was not ready', async () => {
    mockGet.mockResolvedValue(panelData({ track: 'not_ready', photos: [] }))
    const { rerender } = renderPanel()
    await flush()
    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    await flush()
    expect(screen.queryByTestId('ride-photo-places')).toBeNull()

    // The owner retries the route, which now loads and is cached.
    mockGet.mockResolvedValue(panelData())
    for (const routeReady of [false, true]) {
      rerender(
        <RidePhotoPlacesPanel
          statusId={STATUS_ID}
          attachments={attachments}
          activityType="Ride"
          routeReady={routeReady}
        />
      )
      await flush()
    }
    expect(mockGet).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('ride-photo-places')).toBeInTheDocument()
  })

  it('stops asking once the panel is gone', async () => {
    mockGet.mockResolvedValue(panelData({ track: 'not_ready', photos: [] }))
    const { unmount } = renderPanel()
    await flush()
    unmount()
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no photo to place', panelData({ photos: [] })],
    ['no ride', panelData({ track: 'no_ride' })],
    ['no times on the ride', panelData({ track: 'no_timestamps' })]
  ])('shows nothing with %s', async (_label, data) => {
    mockGet.mockResolvedValue(data)
    const { container } = renderPanel()
    await flush()
    expect(container).toBeEmptyDOMElement()
  })

  it('offers a retry when the photos cannot be read', async () => {
    mockGet.mockRejectedValueOnce(new Error('offline'))
    mockGet.mockResolvedValueOnce(panelData())
    renderPanel()
    await flush()
    const retry = within(screen.getByRole('alert')).getByRole('button', {
      name: 'Retry'
    })
    retry.focus()
    fireEvent.click(retry)
    await flush()
    expect(screen.getByTestId('ride-photo-places')).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByTestId('ride-photo-places'))
  })

  it('says so when a retried read has nothing to place', async () => {
    mockGet.mockRejectedValueOnce(new Error('offline'))
    mockGet.mockResolvedValueOnce(panelData({ photos: [] }))
    renderPanel()
    await flush()
    const retry = within(screen.getByRole('alert')).getByRole('button', {
      name: 'Retry'
    })
    retry.focus()
    fireEvent.click(retry)
    await flush()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(
      'There are no photos to place on this ride.'
    )
    expect(document.activeElement).not.toBe(document.body)
  })

  it('says the route is not ready after a Retry, then shows the panel when it loads', async () => {
    mockGet.mockRejectedValueOnce(new Error('offline'))
    mockGet.mockResolvedValueOnce(panelData({ track: 'not_ready', photos: [] }))
    mockGet.mockResolvedValueOnce(panelData({ track: 'not_ready', photos: [] }))
    const { rerender } = renderPanel()
    await flush()
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await flush()
    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    await flush()
    expect(screen.getByRole('status')).toHaveTextContent(
      "The ride's route isn't ready yet. Reload the page to place photos."
    )

    mockGet.mockResolvedValueOnce(panelData())
    for (const routeReady of [false, true]) {
      rerender(
        <RidePhotoPlacesPanel
          statusId={STATUS_ID}
          attachments={attachments}
          activityType="Ride"
          routeReady={routeReady}
        />
      )
      await flush()
    }
    const panel = screen.getByTestId('ride-photo-places')
    // The panel's own announcer, not the clock's `<output>`.
    expect(panel.querySelector('p[role="status"]')).toBeEmptyDOMElement()
  })

  it('names the activity by its type', async () => {
    mockGet.mockResolvedValue(panelData())
    render(
      <RidePhotoPlacesPanel
        statusId={STATUS_ID}
        attachments={attachments}
        routeReady
        activityType="Run"
      />
    )
    await flush()
    expect(
      screen.getByRole('heading', { name: 'Place 3 photos on this run' })
    ).toBeInTheDocument()
    expect(screen.getByText('Before the run')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Your camera has no location. Each photo is placed where the run was at the time it was taken.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/ride/)).toBeNull()
  })

  it('waits for a save in flight before Not now', async () => {
    mockGet.mockResolvedValue(panelData())
    let rejectSave: (error: Error) => void = () => {}
    mockSave.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectSave = reject
      })
    )
    renderPanel()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
    await flush()
    const notNow = screen.getByRole('button', { name: 'Not now' })
    expect(notNow).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(notNow)
    expect(screen.getByTestId('ride-photo-places')).toBeInTheDocument()

    rejectSave(new Error('Failed to fetch'))
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't save the places"
    )
  })
})
