/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'

import { type StatusFitnessFileItem, addFitnessRecording } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { createDeferred } from '@/lib/testing/deferred'

import {
  buildFitnessFile,
  buildStatus,
  getRecordingRow,
  mockGetFitnessFilesByStatus,
  notMe,
  openRecordingPicker,
  renderDetail,
  resetFitnessStatusDetailMocks
} from './FitnessStatusDetail.testUtils'

vi.mock('@/lib/client/fitnessRoutes', () => ({
  getFitnessRouteData: vi.fn()
}))

vi.mock('@/lib/client', async () => ({
  getApiErrorDescription: (await import('@/lib/client/fitnessFiles'))
    .getApiErrorDescription,
  addFitnessRecording: vi.fn(),
  getTranslationCapability: vi.fn().mockResolvedValue({ enabled: false }),
  getTranslationLanguages: vi.fn().mockResolvedValue({}),
  getFitnessFilesByStatus: vi.fn(),
  getFitnessGearList: vi.fn(),
  getFitnessRouteData: vi.fn(),
  makeFitnessFilePrimary: vi.fn(),
  updateFitnessFileGear: vi.fn()
}))

vi.mock('@/lib/utils/mapbox', () => ({
  loadMapboxModule: vi.fn()
}))

// The keyless GL loader never resolves here, so the interactive map stays in its
// initializing state (no real MapLibre script is injected in jsdom).
vi.mock('@/lib/utils/maplibre', () => ({
  loadMaplibreModule: vi.fn(() => new Promise(() => {})),
  OPENFREEMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/bright',
  OPENFREEMAP_HEATMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/positron'
}))

vi.mock('next/navigation', async () => {
  const { mockPush, mockRefresh } = await import('./FitnessStatusDetail.mocks')
  return { useRouter: () => ({ refresh: mockRefresh, push: mockPush }) }
})

vi.mock('@/lib/utils/getStatusDetailPathClient', () => ({
  getStatusDetailPathClient: vi.fn(
    async (status: { id: string }) => `/@actor/${status.id}`
  )
}))

vi.mock('@/lib/components/posts/actor', () => ({
  ActorAvatar: () => <div data-testid="actor-avatar" />
}))

vi.mock('@/lib/components/posts/media', () => ({
  Media: () => <div data-testid="media" />
}))

// The MapKit surface is the one map path that is a component rather than an
// imperative GL handle, so it is where a test can read back the instant the
// page is asking the map to highlight.
vi.mock('@/lib/components/fitness/ActivityRouteMapKit', async () => ({
  ActivityRouteMapKit: (await import('./FitnessStatusDetail.mocks'))
    .MockActivityRouteMapKit
}))

vi.mock('@/lib/components/posts/post', async () => ({
  Post: (await import('./FitnessStatusDetail.mocks')).MockPost
}))

vi.mock('@/lib/components/posts/status-reply-box', () => ({
  StatusReplyBox: () => <div data-testid="comment-composer" />
}))

// Stubbed for the same reason `BrandedDeviceLink` is: this page only has to
// open the shared composer in the right mode against the right status and put
// it in the right place. What each mode renders is
// `lib/components/posts/inline-status-composer.test.tsx`'s job.
vi.mock('@/lib/components/posts/inline-status-composer', async () => ({
  InlineStatusComposer: (await import('./FitnessStatusDetail.mocks'))
    .MockInlineStatusComposer
}))

vi.mock('@/lib/components/posts/actions/reply-button', () => ({
  ReplyButton: ({ onReply }: { onReply?: () => void }) => (
    <button type="button" onClick={() => onReply?.()}>
      Reply
    </button>
  )
}))

vi.mock('@/lib/components/posts/actions/repost-button', () => ({
  RepostButton: () => <button type="button">Boost</button>
}))

vi.mock('@/lib/components/posts/actions/like-button', () => ({
  LikeButton: () => <button type="button">Like</button>
}))

vi.mock('@/lib/components/posts/actions/bookmark-button', () => ({
  BookmarkButton: () => <button type="button">Bookmark</button>
}))

// Flattened rather than driven as a real Radix menu; see MockPostMenu.
vi.mock('@/lib/components/posts/actions/post-menu', async () => ({
  PostMenu: (await import('./FitnessStatusDetail.mocks')).MockPostMenu
}))

// Stubbed rather than rendered: this page only has to forward the right props
// to it. Where each of the three renderings actually goes is asserted in
// `lib/components/posts/BrandedDeviceLink.test.tsx`.
vi.mock('@/lib/components/posts/BrandedDeviceLink', async () => ({
  BrandedDeviceLink: (await import('./FitnessStatusDetail.mocks'))
    .MockBrandedDeviceLink
}))

const mockAddFitnessRecording = vi.mocked(addFitnessRecording)

const watch = (overrides: Partial<StatusFitnessFileItem> = {}) =>
  buildFitnessFile({
    id: 'fit-watch',
    fileName: 'watch.fit',
    deviceName: 'Forerunner 965',
    deviceManufacturer: 'garmin',
    ...overrides
  })

const headUnit = (overrides: Partial<StatusFitnessFileItem> = {}) =>
  buildFitnessFile({
    id: 'fit-edge',
    fileName: 'edge.fit',
    isPrimary: false,
    deviceName: 'Edge 840',
    deviceManufacturer: 'garmin',
    ...overrides
  })

const chooseFile = (name = 'edge.fit') => {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="file"][data-add-recording]'
  )!
  fireEvent.change(input, {
    target: { files: [new File(['fit'], name)] }
  })
}

describe('FitnessStatusDetail "Add recording"', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
    mockAddFitnessRecording.mockReset()
  })

  it('gives the owner a labelled button beside the download, 40px under touch', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch()])
    renderDetail()

    const button = await screen.findByRole('button', { name: 'Add recording' })
    // The words are on the button, not only in a tooltip.
    expect(button).toHaveTextContent('Add recording')
    expect(button).not.toHaveAttribute('aria-label')
    expect(button).toHaveClass(
      'pointer-coarse:size-10',
      'pointer-coarse:w-auto'
    )
    expect(
      document.querySelector('input[type="file"][data-add-recording]')
    ).toHaveAttribute('accept', '.fit,.gpx,.tcx')
  })

  it('gives it to the owner of a post with several recordings too', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch(), headUnit()])
    renderDetail()

    expect(
      await screen.findByRole('button', { name: /Forerunner 965/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Add recording' })
    ).toBeInTheDocument()
  })

  it.each([
    { description: 'a signed-in viewer', currentActor: notMe },
    { description: 'a logged-out reader', currentActor: null }
  ])('shows $description no Add recording', async ({ currentActor }) => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch(), headUnit()])
    renderDetail({ currentActor })

    expect(await screen.findByText('Forerunner 965')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add recording' })
    ).not.toBeInTheDocument()
  })

  it('offers no Add recording before the file is ready, since there is nothing to match against', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch()])
    renderDetail({
      status: buildStatus({
        fitness: { ...buildStatus().fitness, processingStatus: 'failed' }
      } as Parameters<typeof buildStatus>[0])
    })

    expect(
      await screen.findByText("Couldn't process this activity file")
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add recording' })
    ).not.toBeInTheDocument()
  })

  it('adds the recording as another one and says so', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch()])
    const request = createDeferred<StatusFitnessFileItem>()
    mockAddFitnessRecording.mockReturnValue(request.promise)
    renderDetail()
    await screen.findByRole('button', { name: 'Add recording' })

    chooseFile()

    expect(mockAddFitnessRecording).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ name: 'edge.fit' })
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Adding edge.fit…'
    )
    expect(screen.getByRole('button', { name: 'Add recording' })).toBeDisabled()

    request.resolve(headUnit())

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Edge 840 was added as another recording.'
      )
    )
    // The post now has two recordings, so the device line becomes the picker.
    expect(
      await screen.findByRole('button', { name: /Forerunner 965/ })
    ).toBeInTheDocument()
  })

  it('shows the recording as the server stored it', async () => {
    // A post whose primary file was deleted takes the added one as primary.
    mockGetFitnessFilesByStatus.mockResolvedValue([watch({ isPrimary: false })])
    mockAddFitnessRecording.mockResolvedValue(headUnit({ isPrimary: true }))
    renderDetail()
    await screen.findByRole('button', { name: 'Add recording' })

    chooseFile()

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Edge 840 was added as another recording.'
      )
    )
    const menu = await openRecordingPicker('Forerunner 965')
    expect(
      within(getRecordingRow(menu, 'Edge 840')).getByText('Primary')
    ).toBeInTheDocument()
  })

  it('asks for a reload when the server could not read the recording back', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch()])
    mockAddFitnessRecording.mockResolvedValue({
      id: 'fit-new'
    } as StatusFitnessFileItem)
    renderDetail()
    await screen.findByRole('button', { name: 'Add recording' })

    chooseFile()

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'edge.fit was added as another recording. Reload the page to see it.'
      )
    )
    // Still one recording: nothing half-read joined the list.
    expect(
      screen.queryByRole('button', { name: /Forerunner 965/ })
    ).not.toBeInTheDocument()
  })

  it('says why a refused file was not added, and offers another file', async () => {
    mockGetFitnessFilesByStatus.mockResolvedValue([watch()])
    mockAddFitnessRecording.mockRejectedValue(
      new ApiRequestError(
        "This recording doesn't match this activity",
        422,
        undefined,
        {
          error: "This recording doesn't match this activity",
          error_description:
            'It overlaps this activity for 40% of the shorter recording. A recording joins an activity only when they overlap for at least 80% of the shorter one.'
        }
      )
    )
    renderDetail()
    const button = await screen.findByRole('button', { name: 'Add recording' })

    chooseFile('other-ride.fit')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      "This recording doesn't match this activity"
    )
    expect(alert).toHaveTextContent('overlaps this activity for 40%')
    expect(alert).toHaveTextContent("other-ride.fit wasn't added.")

    const input = document.querySelector<HTMLInputElement>(
      'input[type="file"][data-add-recording]'
    )!
    const openPicker = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByRole('button', { name: 'Choose another file' }))

    expect(openPicker).toHaveBeenCalled()
    expect(button).toHaveFocus()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
