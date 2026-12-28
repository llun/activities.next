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

import { useViewerTimeZone } from '@/app/(timeline)/fitness/useViewerTimeZone'
import {
  getFitnessGeneralSettings,
  getFitnessRecords,
  updateFitnessGeneralSettings
} from '@/lib/client'
import type {
  FitnessRecordEntry,
  FitnessRecords,
  FitnessRecordsRange
} from '@/lib/fitness/bestEfforts'

import { PersonalRecordsView } from './PersonalRecordsView'

vi.mock('@/lib/client', () => ({
  getFitnessGeneralSettings: vi.fn(),
  getFitnessRecords: vi.fn(),
  updateFitnessGeneralSettings: vi.fn()
}))

vi.mock('@/app/(timeline)/fitness/useViewerTimeZone', () => ({
  useViewerTimeZone: vi.fn(() => 'Europe/Ljubljana')
}))

type SaveResult = Awaited<ReturnType<typeof updateFitnessGeneralSettings>>

const empty = (key: number): FitnessRecordEntry => ({
  key,
  value: null,
  activity: null
})

const held = (
  key: number,
  value: number,
  title: string
): FitnessRecordEntry => ({
  key,
  value,
  activity: {
    statusId: `status-${key}`,
    statusPath: `/@test1@llun.test/status-${key}`,
    title,
    activityDate: Date.UTC(2026, 5, 14)
  }
})

const records = (
  range: FitnessRecordsRange,
  overrides: Partial<FitnessRecords> = {}
): FitnessRecords => ({
  range,
  years: [2026, 2025],
  power: [5, 60, 300, 1200, 3600].map(empty),
  distance: [1000, 5000, 10000, 21097.5, 42195].map(empty),
  rideLongest: empty(0),
  rideClimbing: empty(0),
  rideDistance: [40000, 100000].map(empty),
  powerCurve: [],
  allTimePowerCurve: [],
  ftpEstimate: null,
  zones: {
    functionalThresholdPower: null,
    maxHeartRate: null,
    restingHeartRate: null
  },
  ...overrides
})

describe('PersonalRecordsView', () => {
  beforeEach(() => {
    // The view keeps its filters here, and jsdom keeps it between tests.
    window.history.replaceState(null, '', '/fitness')
    vi.mocked(getFitnessRecords).mockReset()
    vi.mocked(getFitnessGeneralSettings).mockReset()
    vi.mocked(updateFitnessGeneralSettings).mockReset()
    vi.mocked(useViewerTimeZone).mockReturnValue('Europe/Ljubljana')
  })

  it('waits for the viewer’s zone, and reloads when it changes', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(records('all'))
    vi.mocked(useViewerTimeZone).mockReturnValue(null)

    const { rerender } = render(<PersonalRecordsView />)
    expect(screen.getByText('Loading records')).toBeInTheDocument()
    expect(getFitnessRecords).not.toHaveBeenCalled()

    vi.mocked(useViewerTimeZone).mockReturnValue('Asia/Bangkok')
    rerender(<PersonalRecordsView />)
    await waitFor(() =>
      expect(getFitnessRecords).toHaveBeenCalledWith('all', 'Asia/Bangkok')
    )

    vi.mocked(useViewerTimeZone).mockReturnValue('Pacific/Auckland')
    rerender(<PersonalRecordsView />)
    await waitFor(() =>
      expect(getFitnessRecords).toHaveBeenLastCalledWith(
        'all',
        'Pacific/Auckland'
      )
    )
    expect(getFitnessRecords).toHaveBeenCalledTimes(2)
  })

  it('keeps the season in the address and opens the one it names', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue({
      ...records('2024'),
      years: [2025, 2024]
    })
    window.history.replaceState(null, '', '/fitness/records?range=2024')
    render(<PersonalRecordsView initialParams={{ range: '2024' }} />)

    // Picked before the first load has said which years there are.
    expect(screen.getByRole('radio', { name: '2024' })).toBeChecked()
    await screen.findByRole('radio', { name: '2025' })
    expect(vi.mocked(getFitnessRecords).mock.calls).toEqual([
      ['2024', 'Europe/Ljubljana']
    ])

    fireEvent.click(screen.getByRole('radio', { name: 'Last 90 days' }))
    expect(window.location.search).toBe('?range=90d')
    fireEvent.click(screen.getByRole('radio', { name: 'All time' }))
    expect(window.location.search).toBe('')
  })

  it.each(['1998', '20x4', 'year'])(
    'shows all time for ?range=%s',
    async (range) => {
      vi.mocked(getFitnessRecords).mockImplementation(async (asked) => ({
        ...records(asked),
        years: [2025]
      }))
      window.history.replaceState(null, '', `/fitness/records?range=${range}`)
      render(<PersonalRecordsView initialParams={{ range }} />)

      await waitFor(() =>
        expect(getFitnessRecords).toHaveBeenLastCalledWith(
          'all',
          'Europe/Ljubljana'
        )
      )
      expect(await screen.findByRole('radio', { name: '2025' })).toBeVisible()
      expect(screen.getByRole('radio', { name: 'All time' })).toBeChecked()
    }
  )

  it('lists both records with their activities and a dash for each missing row', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(
      records('all', {
        power: [
          held(5, 1012, 'Sprint session'),
          ...[60, 300, 1200, 3600].map(empty)
        ],
        distance: [
          held(1000, 215.4, 'Track intervals'),
          held(5000, 1290, 'Parkrun'),
          ...[10000, 21097.5, 42195].map(empty)
        ]
      })
    )

    render(<PersonalRecordsView />)

    const power = await screen.findByRole('list', { name: 'Best power' })
    // The whole row is the link: its name carries the label, value, date and
    // activity, and it ends in a chevron with a hover tint.
    const sprint = within(power).getByRole('link', { name: /Sprint session/ })
    expect(sprint).toHaveAttribute('href', '/@test1@llun.test/status-5')
    expect(sprint).toHaveClass('hover:bg-muted')
    expect(sprint.querySelector('[data-slot="row-chevron"]')).not.toBeNull()
    expect(within(sprint).getByText('1012 W')).toBeInTheDocument()
    // The date leads, mono; the activity name follows, muted.
    const date = within(sprint).getByText('14 Jun 2026')
    expect(date).toHaveClass('font-mono')
    const title = within(sprint).getByText('Sprint session')
    expect(title).toHaveClass('text-muted-foreground')
    expect(
      date.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(within(power).getAllByText('No power data yet')).toHaveLength(4)

    const runs = screen.getByRole('list', { name: 'Fastest runs' })
    expect(within(runs).getByText('3:35')).toBeInTheDocument()
    expect(within(runs).getByText('21:30')).toBeInTheDocument()
    // A run record carries its pace.
    expect(within(runs).getByText('3:35 /km')).toBeInTheDocument()
    expect(within(runs).getByText('4:18 /km')).toBeInTheDocument()
    expect(within(runs).getByText('Half marathon')).toBeInTheDocument()
    expect(within(runs).getAllByText('No run long enough yet')).toHaveLength(3)

    expect(
      screen.getByRole('heading', { name: 'Best power' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Fastest runs' })
    ).toBeInTheDocument()
  })

  it('shows the empty state when nothing holds a record', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(records('all'))

    render(<PersonalRecordsView />)

    expect(await screen.findByText('No records yet')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('reloads for the chosen range', async () => {
    vi.mocked(getFitnessRecords).mockImplementation(async (range) =>
      range === '2025'
        ? records('2025')
        : records('all', {
            power: [
              held(5, 900, 'Old sprint'),
              ...[60, 300, 1200, 3600].map(empty)
            ]
          })
    )

    render(<PersonalRecordsView />)
    expect(await screen.findByText('Old sprint')).toBeInTheDocument()
    // The seasons are read in the viewer's own zone.
    expect(getFitnessRecords).toHaveBeenLastCalledWith(
      'all',
      'Europe/Ljubljana'
    )

    // All time, each year with activities, newest first, then 90 days.
    expect(
      screen.getAllByRole('radio').map((radio) => radio.textContent)
    ).toEqual(['All time', '2026', '2025', 'Last 90 days'])
    fireEvent.click(screen.getByRole('radio', { name: '2025' }))

    expect(
      await screen.findByText('No records in this season')
    ).toBeInTheDocument()
    expect(getFitnessRecords).toHaveBeenLastCalledWith(
      '2025',
      'Europe/Ljubljana'
    )
    expect(screen.getByRole('radio', { name: '2025' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
  })

  it('hides the previous range’s records when a range switch fails', async () => {
    vi.mocked(getFitnessRecords)
      .mockResolvedValueOnce(
        records('all', {
          power: [
            held(5, 900, 'All-time sprint'),
            ...[60, 300, 1200, 3600].map(empty)
          ]
        })
      )
      .mockRejectedValueOnce(new Error('Failed to load records.'))

    render(<PersonalRecordsView />)
    expect(await screen.findByText('All-time sprint')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Last 90 days' }))

    expect(
      await screen.findByText('We couldn’t load your records')
    ).toBeInTheDocument()
    expect(screen.queryByText('All-time sprint')).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('shows the loading state, then an error with a retry', async () => {
    vi.mocked(getFitnessRecords)
      .mockRejectedValueOnce(new Error('Failed to load records.'))
      .mockResolvedValueOnce(
        records('all', {
          power: [
            held(5, 800, 'Recovered'),
            ...[60, 300, 1200, 3600].map(empty)
          ]
        })
      )

    render(<PersonalRecordsView />)
    expect(screen.getByText('Loading records')).toBeInTheDocument()

    expect(
      await screen.findByText('We couldn’t load your records')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Recovered')).toBeInTheDocument()
  })

  it('lists ride bests with their speed', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(
      records('all', {
        rideLongest: held(0, 142_600, 'Lake loop'),
        rideClimbing: held(0, 2140, 'Pass day'),
        rideDistance: [held(40000, 4360, 'Tempo'), empty(100000)]
      })
    )

    render(<PersonalRecordsView />)

    const rides = await screen.findByRole('list', { name: 'Ride bests' })
    expect(within(rides).getByText('142.6 km')).toBeInTheDocument()
    expect(within(rides).getByText('2,140 m')).toBeInTheDocument()
    expect(within(rides).getByText('1:12:40')).toBeInTheDocument()
    expect(within(rides).getByText('33.0 km/h')).toBeInTheDocument()
    expect(
      within(rides).getByText('No ride long enough yet')
    ).toBeInTheDocument()
  })

  it('saves the FTP estimate, with the heart rates read just before saving, only when asked', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(
      records('2026', {
        power: [
          ...[5, 60, 300].map(empty),
          held(1200, 244, 'Tempo'),
          empty(3600)
        ],
        powerCurve: [
          { seconds: 1, watts: 850 },
          { seconds: 1200, watts: 244 }
        ],
        allTimePowerCurve: [{ seconds: 1, watts: 900 }],
        ftpEstimate: { watts: 232, twentyMinutes: held(1200, 244, 'Tempo') },
        zones: {
          functionalThresholdPower: 220,
          maxHeartRate: 185,
          restingHeartRate: 50
        }
      })
    )
    // The heart rates changed on the zones page after this season loaded.
    vi.mocked(getFitnessGeneralSettings).mockResolvedValue({
      privacyLocations: [],
      functionalThresholdPower: 220,
      maxHeartRate: 190,
      restingHeartRate: 48
    })
    vi.mocked(updateFitnessGeneralSettings).mockResolvedValue({
      ok: true,
      data: {
        functionalThresholdPower: 232,
        maxHeartRate: 190,
        restingHeartRate: 48
      }
    } as SaveResult)

    render(<PersonalRecordsView />)

    expect(
      await screen.findByRole('heading', { name: 'Power curve' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(/estimated FTP: 95% of your best 20 minutes in 2026/)
    ).toBeInTheDocument()
    expect(screen.getByText('Zones use 220 W today.')).toBeInTheDocument()
    expect(updateFitnessGeneralSettings).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Use as my FTP' }))

    expect(
      await screen.findByText('Saved. Your zones use 232 W from today.')
    ).toBeInTheDocument()
    expect(updateFitnessGeneralSettings).toHaveBeenCalledWith({
      functionalThresholdPower: 232,
      maxHeartRate: 190,
      restingHeartRate: 48
    })
    await waitFor(() =>
      expect(screen.getByText('Zones use 232 W today.')).toBeInTheDocument()
    )
    expect(screen.getByRole('button', { name: 'Use as my FTP' })).toBeDisabled()
  })

  const withEstimate = (watts: number, range: FitnessRecordsRange = 'all') =>
    records(range, {
      power: [
        ...[5, 60, 300].map(empty),
        held(1200, 250, 'Tempo'),
        empty(3600)
      ],
      powerCurve: [
        { seconds: 1, watts: 850 },
        { seconds: 1200, watts: 250 }
      ],
      allTimePowerCurve: [
        { seconds: 1, watts: 850 },
        { seconds: 1200, watts: 250 }
      ],
      ftpEstimate: { watts, twentyMinutes: held(1200, 250, 'Tempo') }
    })

  it.each([
    [49, false],
    [50, true],
    [700, true],
    [701, false]
  ])(
    'offers an FTP of %i W only inside the zones form’s range (%s)',
    async (watts, enabled) => {
      vi.mocked(getFitnessRecords).mockResolvedValue(withEstimate(watts))

      render(<PersonalRecordsView />)

      const button = await screen.findByRole('button', {
        name: 'Use as my FTP'
      })
      if (enabled) {
        expect(button).toBeEnabled()
        expect(
          screen.queryByText('An FTP must be between 50 and 700 W.')
        ).not.toBeInTheDocument()
      } else {
        expect(button).toBeDisabled()
        expect(
          screen.getByText('An FTP must be between 50 and 700 W.')
        ).toBeInTheDocument()
      }
    }
  )

  it('shows the reason a save was refused', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(withEstimate(240))
    vi.mocked(getFitnessGeneralSettings).mockResolvedValue({
      privacyLocations: []
    })
    vi.mocked(updateFitnessGeneralSettings).mockResolvedValue({
      ok: false,
      data: { error: 'Nope' }
    } as SaveResult)

    render(<PersonalRecordsView />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use as my FTP' })
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('Nope')
    expect(screen.getByRole('button', { name: 'Use as my FTP' })).toBeEnabled()
  })

  it('says the save failed when it throws, and when the zones cannot be read', async () => {
    vi.mocked(getFitnessRecords).mockResolvedValue(withEstimate(240))
    vi.mocked(getFitnessGeneralSettings)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ privacyLocations: [] })
    vi.mocked(updateFitnessGeneralSettings).mockRejectedValueOnce(
      new Error('offline')
    )

    render(<PersonalRecordsView />)
    const button = await screen.findByRole('button', { name: 'Use as my FTP' })

    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to save your FTP.'
    )
    // Nothing was saved with heart rates it could not read.
    expect(updateFitnessGeneralSettings).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Use as my FTP' }))
    await waitFor(() =>
      expect(updateFitnessGeneralSettings).toHaveBeenCalledTimes(1)
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to save your FTP.'
    )
  })

  it('holds “Use as my FTP” while another season loads', async () => {
    let finish: (value: FitnessRecords) => void = () => {}
    vi.mocked(getFitnessRecords)
      .mockResolvedValueOnce(withEstimate(240))
      .mockImplementationOnce(
        () =>
          new Promise<FitnessRecords>((resolve) => {
            finish = resolve
          })
      )

    render(<PersonalRecordsView />)
    expect(
      await screen.findByRole('button', { name: 'Use as my FTP' })
    ).toBeEnabled()

    fireEvent.click(screen.getByRole('radio', { name: '2025' }))
    expect(screen.getByRole('button', { name: 'Use as my FTP' })).toBeDisabled()

    finish(withEstimate(200, '2025'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Use as my FTP' })
      ).toBeEnabled()
    )
    expect(
      screen.getByText(/95% of your best 20 minutes in 2025/)
    ).toBeInTheDocument()
  })
})
