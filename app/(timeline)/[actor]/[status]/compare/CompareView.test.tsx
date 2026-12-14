/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import type { FitnessCompareStreams } from '@/lib/fitness/compareStreams'
import type { CompareFileInfo } from '@/lib/services/fitness-files/compareFiles'

import { CompareView } from './CompareView'

const mockGetFitnessCompareStreams = vi.fn()
vi.mock('@/lib/client/fitnessRoutes', () => ({
  getFitnessCompareStreams: (id: string) => mockGetFitnessCompareStreams(id)
}))

const STATUS_PATH = '/@rider@llun.test/ride1'
const PATH = `${STATUS_PATH}/compare`

const mockReplace = vi.fn()
let mockSearch = ''
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => PATH,
  useSearchParams: () => new URLSearchParams(mockSearch)
}))

const START = Date.UTC(2026, 2, 1, 8, 0, 0)

const info = (id: string, extra: Partial<CompareFileInfo> = {}) =>
  ({
    id,
    label: `Device ${id}`,
    activityLabel: 'Indoor cycling',
    startTime: START,
    durationSeconds: 1_800,
    distanceMeters: null,
    fileName: `${id}.fit`,
    hasMapData: false,
    isPrimary: false,
    ...extra
  }) satisfies CompareFileInfo

const streams = (
  power: number,
  extra: Partial<FitnessCompareStreams> = {}
): FitnessCompareStreams => {
  const elapsedSeconds = Array.from({ length: 600 }, (_, index) => index)
  return {
    totalDurationSeconds: 599,
    startTimestamp: START,
    elapsedSeconds,
    power: elapsedSeconds.map(() => power),
    heartRate: elapsedSeconds.map(() => 140),
    ...extra
  }
}

const renderView = (files: CompareFileInfo[], props = {}) =>
  render(
    <CompareView
      activityTitle="Morning ride"
      statusPath={STATUS_PATH}
      files={files}
      unavailableCount={0}
      candidates={[]}
      recordingCount={files.length}
      trainingZones={null}
      {...props}
    />
  )

describe('CompareView', () => {
  beforeEach(() => {
    mockSearch = ''
    mockReplace.mockReset()
    mockGetFitnessCompareStreams.mockReset()
  })

  it('asks for recordings when none of the asked-for ones are there', () => {
    renderView([], { candidates: [info('x')] })
    expect(
      screen.getByRole('heading', { name: 'Pick recordings to compare' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Add recording' })
    ).toBeInTheDocument()
    expect(mockGetFitnessCompareStreams).not.toHaveBeenCalled()
  })

  it('says how many asked-for recordings it left out', () => {
    renderView([], { unavailableCount: 2 })
    expect(
      screen.getByText('2 recordings are not available')
    ).toBeInTheDocument()
  })

  it('names the activity, leads back to it, and offers no Add with nothing left to add', () => {
    mockGetFitnessCompareStreams.mockReturnValue(new Promise(() => {}))
    renderView([info('a'), info('b')])
    expect(
      screen.getByRole('heading', { name: 'Compare recordings' })
    ).toBeInTheDocument()
    expect(screen.getByText('Morning ride')).toBeInTheDocument()
    expect(
      screen.getAllByRole('link', { name: 'Back to activity' })[0]
    ).toHaveAttribute('href', STATUS_PATH)
    expect(screen.queryByRole('button', { name: 'Add recording' })).toBeNull()
    expect(screen.getByText('Device a')).toBeInTheDocument()
  })

  it('keeps the last recording on the page', async () => {
    mockSearch = 'files=a,b'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b')])

    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    // A second Remove before the server answers would empty the page, and an
    // empty \`files\` would bring every recording back: it is ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Remove B' }))
    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=b`, {
      scroll: false
    })
  })

  it('shows no Remove for a single recording', async () => {
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a')])
    await screen.findByRole('group', { name: /Streams chart/ })
    expect(screen.queryByRole('button', { name: 'Remove A' })).toBeNull()
  })

  it('loads each file once and shows the chart and summary for two recordings', async () => {
    mockGetFitnessCompareStreams.mockImplementation(async (id: string) =>
      id === 'a' ? streams(200) : streams(220)
    )
    renderView([info('a'), info('b')])

    const chart = await screen.findByRole('group', { name: /Streams chart/ })
    expect(within(chart).getByText('Power')).toBeInTheDocument()
    expect(within(chart).getByText('Heart rate')).toBeInTheDocument()
    // The same session twice: lined up by clock, with the difference row.
    expect(within(chart).getByText('Power difference')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Synced clock' })).toBeChecked()

    const summary = screen.getByRole('table', { name: 'Comparison summary' })
    expect(within(summary).getAllByText(/\+20/).length).toBeGreaterThan(0)

    expect(mockGetFitnessCompareStreams).toHaveBeenCalledTimes(2)
  })

  it('counts a stream only when some recordings lack it', async () => {
    mockGetFitnessCompareStreams.mockImplementation(async (id: string) =>
      id === 'a'
        ? streams(200, { cadence: Array.from({ length: 600 }, () => 90) })
        : streams(220)
    )
    renderView([info('a'), info('b')])

    const group = await screen.findByRole('group', { name: 'Streams to show' })
    // Both have power: no "2 of 2" counter.
    const power = within(group).getByRole('button', { name: 'Power' })
    expect(power).toHaveTextContent(/^Power$/)
    // Only one has cadence: the count explains a missing line.
    const cadence = within(group).getByRole('button', { name: /^Cadence/ })
    expect(cadence).toHaveTextContent('Cadence1 of 2 recordings')
    // A pressed stream has a filled swatch, an unpressed one an empty one.
    for (const button of within(group).getAllByRole('button')) {
      expect(button.querySelector('[data-swatch]')).toHaveAttribute(
        'data-swatch',
        button.getAttribute('aria-pressed') === 'true' ? 'filled' : 'empty'
      )
    }
  })

  it('offers a retry when a file’s streams fail to load', async () => {
    mockGetFitnessCompareStreams
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValue(streams(200))
    renderView([info('a')])

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await screen.findByRole('group', { name: /Streams chart/ })
    expect(mockGetFitnessCompareStreams).toHaveBeenCalledTimes(2)
  })

  it('keeps each file’s offset when the server left an asked-for file out', async () => {
    // b was deleted: c keeps its own 5 s, not b's place in the list.
    mockSearch = 'files=a,b,c&offset=0,9,5'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('c')], { unavailableCount: 1 })

    const offset = await screen.findByRole('group', { name: 'B offset' })
    expect(within(offset).getByText('+5 s')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(`${PATH}?files=c&offset=5`, {
        scroll: false
      })
    )
  })

  it('writes the kept files back with a nudged offset', async () => {
    mockSearch = 'files=a,b,c&offset=0,9,5'
    const replaceState = vi.spyOn(window.history, 'replaceState')
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('c')], { unavailableCount: 1 })

    fireEvent.click(
      await screen.findByRole('button', { name: 'Move B 1 second later' })
    )
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      '',
      `${PATH}?files=a%2Cc&offset=0%2C6`
    )
    replaceState.mockRestore()
  })

  it('builds a second quick Add on the first, before the server answers', async () => {
    mockSearch = 'files=a'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a')], { candidates: [info('x'), info('y')] })

    fireEvent.click(screen.getByRole('button', { name: 'Add recording' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Device x' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Device y' }))
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=a%2Cx%2Cy`, {
      scroll: false
    })
  })

  it('builds on the server’s list once it arrives, and a Remove keeps a pending Add', async () => {
    mockSearch = 'files=a,b'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    const candidates = [info('x'), info('y')]
    const view = renderView([info('a'), info('b')], { candidates })

    fireEvent.click(screen.getByRole('button', { name: 'Add recording' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Device x' }))
    // Closing the dialog and removing b before the server answers keeps x.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Remove B' }))
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=a%2Cx`, {
      scroll: false
    })

    // The server says only a is there (x failed to land): the next Add
    // builds on that, not on the pending list.
    mockSearch = 'files=a'
    view.rerender(
      <CompareView
        files={[info('a')]}
        activityTitle="Morning ride"
        statusPath={STATUS_PATH}
        unavailableCount={0}
        candidates={candidates}
        recordingCount={3}
        trainingZones={null}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add recording' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Device y' }))
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=a%2Cy`, {
      scroll: false
    })
  })

  it('keeps each file’s offset across two Removes before the server answers', async () => {
    mockSearch = 'files=a,b,c&offset=0,0,7'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b'), info('c')])
    await screen.findByRole('group', { name: /Streams chart/ })

    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    expect(mockReplace).toHaveBeenLastCalledWith(
      `${PATH}?files=b%2Cc&offset=0%2C7`,
      { scroll: false }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove B' }))
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=c&offset=7`, {
      scroll: false
    })
  })

  it('sends a nudge made during a Remove through the router, on the pending list', async () => {
    mockSearch = 'files=a,b,c&offset=0,0,7&base=b'
    const replaceState = vi.spyOn(window.history, 'replaceState')
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b'), info('c')])
    await screen.findByRole('group', { name: /Streams chart/ })

    fireEvent.click(screen.getByRole('button', { name: 'Remove B' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Move C 1 second later' })
    )
    // The nudge keeps the Remove (and its cleared baseline) instead of
    // writing the old list back in place.
    expect(replaceState).not.toHaveBeenCalled()
    expect(mockReplace).toHaveBeenLastCalledWith(
      `${PATH}?files=a%2Cc&offset=0%2C8`,
      { scroll: false }
    )
    // A second nudge adds to the first while the page is still on its way.
    fireEvent.click(
      screen.getByRole('button', { name: 'Move C 1 second later' })
    )
    expect(mockReplace).toHaveBeenLastCalledWith(
      `${PATH}?files=a%2Cc&offset=0%2C9`,
      { scroll: false }
    )
    replaceState.mockRestore()
  })

  it('keeps a file Auto-sync can’t line up where it sits against the baseline', async () => {
    // Flat streams give Auto-sync nothing to match, so b keeps its place 5 s
    // after a while a, the baseline, moves to 0.
    mockSearch = 'files=a,b&offset=5,10'
    const replaceState = vi.spyOn(window.history, 'replaceState')
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b')])

    fireEvent.click(await screen.findByRole('button', { name: 'Auto-sync' }))
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      '',
      `${PATH}?files=a%2Cb&offset=0%2C5`
    )
    replaceState.mockRestore()
  })

  it('keeps a baseline picked during a Remove when another file is removed', async () => {
    mockSearch = 'files=a,b,c'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b'), info('c')])
    await screen.findByRole('group', { name: /Streams chart/ })

    fireEvent.click(screen.getByRole('button', { name: 'Remove C' }))
    // b is made the baseline before the server answers, then a goes too.
    fireEvent.click(screen.getByRole('button', { name: 'Make B the baseline' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    expect(mockReplace).toHaveBeenLastCalledWith(`${PATH}?files=b&base=b`, {
      scroll: false
    })
  })

  it('keeps the chart readout after a tap, and clears it when a mouse or pen leaves', async () => {
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    const view = renderView([info('a')])
    const chart = await screen.findByRole('group', { name: /Streams chart/ })
    const readout = () =>
      view.container.querySelector('.pointer-events-none.absolute.top-0')

    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    expect(readout()).not.toBeNull()
    // A finger lifting fires a touch pointerleave: the readout stays.
    fireEvent.pointerLeave(chart, { pointerType: 'touch' })
    expect(readout()).not.toBeNull()
    fireEvent.pointerLeave(chart, { pointerType: 'mouse' })
    expect(readout()).toBeNull()
    // A hovering pen never focuses the chart, so leaving clears it too.
    fireEvent.keyDown(chart, { key: 'ArrowRight' })
    fireEvent.pointerLeave(chart, { pointerType: 'pen' })
    expect(readout()).toBeNull()
  })

  it('keeps the dialog open when the first Add moves its button to the header', async () => {
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    const candidates = [info('x'), info('y')]
    const view = renderView([], { candidates })

    fireEvent.click(screen.getByRole('button', { name: 'Add recording' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Device x' }))
    mockSearch = 'files=x'
    view.rerender(
      <CompareView
        files={[info('x')]}
        activityTitle="Morning ride"
        statusPath={STATUS_PATH}
        unavailableCount={0}
        candidates={candidates}
        recordingCount={3}
        trainingZones={null}
      />
    )
    expect(
      screen.getByRole('button', { name: 'Add Device y' })
    ).toBeInTheDocument()
  })

  it('closes the dialog once nothing is left to add, and keeps it shut after a Remove', async () => {
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    const view = renderView([info('a')], {
      candidates: [info('b')],
      recordingCount: 2
    })

    fireEvent.click(screen.getByRole('button', { name: 'Add recording' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Device b' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const at = (files: CompareFileInfo[], candidates: CompareFileInfo[]) => (
      <CompareView
        files={files}
        activityTitle="Morning ride"
        statusPath={STATUS_PATH}
        unavailableCount={0}
        candidates={candidates}
        recordingCount={2}
        trainingZones={null}
      />
    )
    mockSearch = 'files=a,b'
    view.rerender(at([info('a'), info('b')], []))
    mockSearch = 'files=a'
    view.rerender(at([info('a')], [info('b')]))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('draws a flat power curve without NaN', async () => {
    mockGetFitnessCompareStreams.mockResolvedValue(streams(0))
    const { container } = renderView([info('a'), info('b')])
    await screen.findByRole('group', { name: /Streams chart/ })
    const paths = Array.from(container.querySelectorAll('path')).map(
      (path) => path.getAttribute('d') ?? ''
    )
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.some((d) => d.includes('NaN'))).toBe(false)
  })

  // On a 390px phone: no file name repeated under the same label, the power
  // curve's seven columns on tighter padding, a lap's figures stacked (one
  // line per lap from `sm`).
  it('fits a phone: no repeated file name, tight curve cells, stacked lap figures', async () => {
    const laps = [
      { startElapsedSeconds: 0, durationSeconds: 300, distanceMeters: 2000 },
      { startElapsedSeconds: 300, durationSeconds: 299, distanceMeters: 2000 }
    ]
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200, { laps }))
    renderView([info('a', { fileName: 'Device a' }), info('b')])

    const curve = await screen.findByRole('table', {
      name: 'Best power by duration'
    })
    expect(within(curve).getByRole('columnheader', { name: '1h' })).toHaveClass(
      'px-2',
      'sm:px-3'
    )
    // A's label is its file name, so it shows once; B's file name still shows.
    expect(screen.getAllByText('Device a')).toHaveLength(1)
    expect(screen.getByText('b.fit')).toBeInTheDocument()

    const lapTable = screen.getByRole('table', { name: 'Laps by file' })
    const cell = within(lapTable).getAllByText('200 W')[0].parentElement
    expect(cell).toHaveClass('flex-col', 'sm:flex-row')
  })

  it('removes a file through the router, keeping the others', async () => {
    mockSearch = 'files=a,b'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b')])

    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(`${PATH}?files=b`, {
        scroll: false
      })
    )
  })
})
