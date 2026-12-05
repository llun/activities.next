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
vi.mock('@/lib/client', () => ({
  getFitnessCompareStreams: (id: string) => mockGetFitnessCompareStreams(id)
}))

const mockReplace = vi.fn()
let mockSearch = ''
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/fitness/compare',
  useSearchParams: () => new URLSearchParams(mockSearch)
}))

const START = Date.UTC(2026, 2, 1, 8, 0, 0)

const info = (id: string, extra: Partial<CompareFileInfo> = {}) =>
  ({
    id,
    title: `Ride ${id}`,
    activityLabel: 'Indoor cycling',
    startTime: START,
    durationSeconds: 1_800,
    distanceMeters: null,
    fileName: `${id}.fit`,
    deviceName: null,
    hasMapData: false,
    isPrimary: true,
    statusPath: null,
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
      files={files}
      unavailableCount={0}
      candidates={[]}
      trainingZones={null}
      query=""
      {...props}
    />
  )

describe('CompareView', () => {
  beforeEach(() => {
    mockSearch = ''
    mockReplace.mockReset()
    mockGetFitnessCompareStreams.mockReset()
  })

  it('asks for activities when none are picked', () => {
    renderView([])
    expect(
      screen.getByRole('heading', { name: 'Pick activities to compare' })
    ).toBeInTheDocument()
    expect(mockGetFitnessCompareStreams).not.toHaveBeenCalled()
  })

  it('says how many asked-for activities it left out', () => {
    renderView([], { unavailableCount: 2 })
    expect(
      screen.getByText('2 activities are not available')
    ).toBeInTheDocument()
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
      expect(mockReplace).toHaveBeenCalledWith(
        '/fitness/compare?files=c&offset=5',
        { scroll: false }
      )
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
      '/fitness/compare?files=a%2Cc&offset=0%2C6'
    )
    replaceState.mockRestore()
  })

  it('removes a file through the router, keeping the others', async () => {
    mockSearch = 'files=a,b'
    mockGetFitnessCompareStreams.mockResolvedValue(streams(200))
    renderView([info('a'), info('b')])

    fireEvent.click(screen.getByRole('button', { name: 'Remove A' }))
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('/fitness/compare?files=b', {
        scroll: false
      })
    )
  })
})
