/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { getFitnessTraining } from '@/lib/client'
import type { FitnessTrainingSummary } from '@/lib/fitness/trainingSummary'

import { TrainingView } from './TrainingView'

vi.mock('@/lib/client', () => ({
  getFitnessTraining: vi.fn()
}))

const mockZone = vi.fn<() => string | null>(() => 'Europe/Ljubljana')
vi.mock('@/app/(timeline)/fitness/useViewerTimeZone', () => ({
  useViewerTimeZone: () => mockZone()
}))

const mockGet = vi.mocked(getFitnessTraining)

const SUMMARY: FitnessTrainingSummary = {
  range: '6m',
  from: '2026-06-12',
  to: '2026-12-10',
  days: [
    { date: '2026-12-09', load: 80, fitness: 24.6, fatigue: 44, form: -19.4 },
    { date: '2026-12-10', load: 0, fitness: 25.2, fatigue: 46.1, form: -20.4 }
  ],
  current: { fitness: 25.2, fatigue: 46.1, form: -20.4 },
  thisWeek: { load: 412, seconds: 6 * 3600 + 20 * 60 },
  weeks: [
    { weekStart: '2026-11-30', seconds: { ride: 3600 } },
    { weekStart: '2026-12-07', seconds: { ride: 18000, run: 4800 } }
  ],
  activitiesWithoutLoad: 3,
  hasThresholds: true
}

describe('TrainingView', () => {
  beforeEach(() => {
    // The view keeps its filters here, and jsdom keeps it between tests.
    window.history.replaceState(null, '', '/fitness')
    mockGet.mockReset()
    mockZone.mockReturnValue('Europe/Ljubljana')
  })

  it('shows fitness, fatigue, form with its band and this week', async () => {
    mockGet.mockResolvedValue(SUMMARY)
    render(<TrainingView />)

    expect((await screen.findAllByText('Productive'))[0]).toBeInTheDocument()
    expect(mockGet).toHaveBeenCalledWith('6m', 'Europe/Ljubljana')
    const cell = (label: string) =>
      screen.getByText(label, { selector: 'dt, span, p, div' }).closest('div')
    expect(cell('Fitness')).toHaveTextContent('25')
    expect(cell('Fatigue')).toHaveTextContent('46')
    expect(cell('Form')).toHaveTextContent('-20 Productive')
    expect(cell('This week')).toHaveTextContent('412 load · 6h 20m')
    expect(
      screen.getByText(
        /3 activities in this range add no load: no power or heart rate, or no zones yet for their sport\./
      )
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Zones' })).toHaveAttribute(
      'href',
      '/fitness/zones'
    )
  })

  it('keeps the range in the address and opens the one it names', async () => {
    mockGet.mockResolvedValue(SUMMARY)
    window.history.replaceState(null, '', '/fitness/training?range=1y')
    render(<TrainingView initialParams={{ range: '1y' }} />)

    await waitFor(() =>
      expect(mockGet).toHaveBeenCalledWith('1y', 'Europe/Ljubljana')
    )
    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('radio', { name: '1 year' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: '90 days' }))
    expect(window.location.search).toBe('?range=90d')
    // The default needs no parameter.
    fireEvent.click(screen.getByRole('radio', { name: '6 months' }))
    expect(window.location.search).toBe('')
  })

  it('shows six months for a range there is not', async () => {
    mockGet.mockResolvedValue(SUMMARY)
    window.history.replaceState(null, '', '/fitness/training?range=5y')
    render(<TrainingView initialParams={{ range: '5y' }} />)

    await waitFor(() =>
      expect(mockGet).toHaveBeenCalledWith('6m', 'Europe/Ljubljana')
    )
  })

  it('waits for the viewer’s zone before it loads', () => {
    mockZone.mockReturnValue(null)
    render(<TrainingView />)
    expect(mockGet).not.toHaveBeenCalled()
    expect(screen.getByText('Loading your training')).toBeInTheDocument()
  })

  it('loads another range when picked', async () => {
    mockGet.mockResolvedValue(SUMMARY)
    render(<TrainingView />)
    await screen.findAllByText('Productive')

    fireEvent.click(screen.getByRole('radio', { name: '1 year' }))
    await waitFor(() =>
      expect(mockGet).toHaveBeenLastCalledWith('1y', 'Europe/Ljubljana')
    )
    fireEvent.click(screen.getByRole('radio', { name: '90 days' }))
    await waitFor(() =>
      expect(mockGet).toHaveBeenLastCalledWith('90d', 'Europe/Ljubljana')
    )
  })

  it('points to Zones when no FTP or max heart rate is set', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      current: null,
      hasThresholds: false
    })
    render(<TrainingView />)

    expect(
      await screen.findByText('Set your zones to see your training load')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open Zones' })).toHaveAttribute(
      'href',
      '/fitness/zones'
    )
    expect(screen.queryByText(/add no load/)).not.toBeInTheDocument()
  })

  it('says there is no load yet when nothing has scored', async () => {
    mockGet.mockResolvedValue({
      ...SUMMARY,
      current: null,
      activitiesWithoutLoad: 1
    })
    render(<TrainingView />)

    expect(await screen.findByText('No training load yet')).toBeInTheDocument()
    expect(
      screen.getByText(
        /1 activity in this range adds no load: no power or heart rate, or no zones yet for its sport\./
      )
    ).toBeInTheDocument()
  })

  it('shows a failure with a retry', async () => {
    mockGet.mockRejectedValueOnce(new Error('Server is down'))
    mockGet.mockResolvedValueOnce(SUMMARY)
    render(<TrainingView />)

    expect(await screen.findByText('Server is down')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }))
    expect((await screen.findAllByText('Productive'))[0]).toBeInTheDocument()
  })
})
