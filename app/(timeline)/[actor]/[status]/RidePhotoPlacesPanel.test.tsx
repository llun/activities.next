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
import type { Attachment } from '@/lib/types/domain/attachment'

import { RidePhotoPlacesPanel, formatClockOffset } from './RidePhotoPlacesPanel'

vi.mock('@/lib/client', () => ({
  getRidePhotoPlaces: vi.fn(),
  saveRidePhotoPlaces: vi.fn()
}))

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
  placement: RidePhotoPlaceRow['placement']
): RidePhotoPlaceRow => ({
  mediaId: `media-${id}`,
  attachmentId: `attachment-${id}`,
  previewUrl: `https://activities.local/${id}.jpg`,
  takenAt: TAKEN_AT,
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
    expect(screen.queryByRole('button', { name: 'Save places' })).toBeNull()
    // Focus stays where the panel was.
    expect(document.activeElement).not.toBe(document.body)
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

  it('keeps the panel and says why when a save fails', async () => {
    mockGet.mockResolvedValue(panelData())
    mockSave.mockRejectedValue(new Error('Conflict'))
    renderPanel()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Save places' }))
    await flush()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent("Couldn't save the places")
    expect(alert).toHaveTextContent('Conflict')
    expect(mockRefresh).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save places' })).toBeEnabled()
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

  it('hides on Not now', async () => {
    mockGet.mockResolvedValue(panelData())
    renderPanel()
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByTestId('ride-photo-places')).toBeNull()
    expect(mockSave).not.toHaveBeenCalled()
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
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await flush()
    expect(screen.getByTestId('ride-photo-places')).toBeInTheDocument()
  })
})
