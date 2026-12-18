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

import {
  deleteFitnessThresholdHistoryEntry,
  getFitnessThresholdHistory,
  saveFitnessThresholdHistoryEntry
} from '@/lib/client'
import type { TrainingThresholdsEntry } from '@/lib/fitness/trainingLoad'

import { FitnessThresholdHistory } from './FitnessThresholdHistory'

vi.mock('@/lib/client', () => ({
  getFitnessThresholdHistory: vi.fn(),
  saveFitnessThresholdHistoryEntry: vi.fn(),
  deleteFitnessThresholdHistoryEntry: vi.fn()
}))

const mockGet = vi.mocked(getFitnessThresholdHistory)
const mockSave = vi.mocked(saveFitnessThresholdHistoryEntry)
const mockDelete = vi.mocked(deleteFitnessThresholdHistoryEntry)

const EPOCH: TrainingThresholdsEntry = {
  id: 'epoch',
  effectiveFrom: 0,
  functionalThresholdPower: 228,
  maxHeartRate: 188,
  restingHeartRate: 52,
  source: 'settings'
}
const HAND: TrainingThresholdsEntry = {
  id: 'hand',
  effectiveFrom: new Date(2026, 1, 2).getTime(),
  functionalThresholdPower: 235,
  maxHeartRate: 188,
  restingHeartRate: null,
  source: 'manual'
}
const NOW: TrainingThresholdsEntry = {
  id: 'now',
  effectiveFrom: new Date(2026, 10, 3, 9, 30).getTime(),
  functionalThresholdPower: 260,
  maxHeartRate: 186,
  restingHeartRate: null,
  source: 'settings'
}

const rows = () =>
  within(screen.getByRole('table', { name: 'Zones history' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => {
          // The phone copy of the row's action, under the date, is left out:
          // the last column holds it from the small breakpoint up.
          const copy = cell.cloneNode(true) as HTMLElement
          copy.querySelector('[data-phone-action]')?.remove()
          return copy.textContent?.replace(/\s+/g, ' ').trim()
        })
    )

describe('FitnessThresholdHistory', () => {
  beforeEach(() => {
    mockGet.mockReset()
    mockSave.mockReset()
    mockDelete.mockReset()
  })

  it('lists the values newest first, the newest in use and the oldest before the next date', () => {
    render(<FitnessThresholdHistory initialEntries={[EPOCH, NOW, HAND]} />)

    const [inUse, hand, epoch] = rows()
    expect(inUse.slice(1, 4)).toEqual(['260 W', '186 bpm', '—'])
    expect(inUse[4]).toBe('In use now')
    expect(hand[0]).toMatch(/^From .*2026$/)
    expect(hand[4]).toMatch(/^Added by hand · Edit/)
    expect(epoch[0]).toBe(`Before ${hand[0]?.replace('From ', '')}`)
    expect(epoch[4]).toMatch(/^Edit/)
    expect(epoch[4]).not.toMatch(/Added by hand/)
  })

  it('shows an empty state with no history', () => {
    render(<FitnessThresholdHistory initialEntries={[]} />)
    expect(screen.getByText(/No dated values yet/)).toBeInTheDocument()
  })

  it('adds a past value from the start of the picked day and reads the list back', async () => {
    mockSave.mockResolvedValue({ ...HAND, id: 'added' })
    mockGet.mockResolvedValue([EPOCH, HAND, NOW])
    render(<FitnessThresholdHistory initialEntries={[EPOCH, NOW]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add a past value' }))
    fireEvent.change(screen.getByLabelText('Applies from'), {
      target: { value: '2026-02-02' }
    })
    fireEvent.change(screen.getByLabelText('Functional threshold power (W)'), {
      target: { value: '235' }
    })
    fireEvent.change(screen.getByLabelText('Max heart rate (bpm)'), {
      target: { value: '188' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save value' }))

    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    expect(mockSave).toHaveBeenCalledWith(
      {
        effectiveFrom: new Date(2026, 1, 2).getTime(),
        functionalThresholdPower: 235,
        maxHeartRate: 188,
        restingHeartRate: null
      },
      undefined
    )
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(screen.queryByLabelText('Applies from')).not.toBeInTheDocument()
  })

  it('will not save a value dated on or after the one in use', () => {
    render(<FitnessThresholdHistory initialEntries={[EPOCH, NOW]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add a past value' }))
    fireEvent.change(screen.getByLabelText('Applies from'), {
      target: { value: '2026-12-01' }
    })
    fireEvent.change(screen.getByLabelText('Functional threshold power (W)'), {
      target: { value: '235' }
    })

    expect(
      screen.getByText('A past value must start before the values in use now')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save value' })).toBeDisabled()
  })

  it('shows the server’s refusal and keeps the form open', async () => {
    mockSave.mockRejectedValue(
      new Error('Another value already starts on that date.')
    )
    render(<FitnessThresholdHistory initialEntries={[EPOCH, HAND, NOW]} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0])
    expect(screen.getByLabelText('Applies from')).toHaveValue('2026-02-02')
    fireEvent.click(screen.getByRole('button', { name: 'Save value' }))

    expect(
      await screen.findByText('Another value already starts on that date.')
    ).toBeInTheDocument()
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({ effectiveFrom: HAND.effectiveFrom }),
      'hand'
    )
    expect(screen.getByLabelText('Applies from')).toBeInTheDocument()
  })

  it('removes a past value after confirming', async () => {
    mockDelete.mockResolvedValue()
    mockGet.mockResolvedValue([EPOCH, NOW])
    render(<FitnessThresholdHistory initialEntries={[EPOCH, HAND, NOW]} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Remove'
      })
    )

    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('hand'))
    await waitFor(() => expect(rows()).toHaveLength(2))
  })

  it('keeps a zones save’s own instant when an edit leaves the day alone', async () => {
    const saved: TrainingThresholdsEntry = {
      id: 'saved',
      effectiveFrom: new Date(2026, 5, 3, 9, 30).getTime(),
      functionalThresholdPower: 240,
      maxHeartRate: 188,
      restingHeartRate: null,
      source: 'settings'
    }
    mockSave.mockResolvedValue({ ...saved, source: 'manual' })
    mockGet.mockResolvedValue([EPOCH, saved, NOW])
    render(<FitnessThresholdHistory initialEntries={[EPOCH, saved, NOW]} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0])
    expect(screen.getByLabelText('Applies from')).toHaveValue('2026-06-03')
    fireEvent.change(screen.getByLabelText('Functional threshold power (W)'), {
      target: { value: '245' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save value' }))

    await waitFor(() => expect(mockSave).toHaveBeenCalled())
    expect(mockSave).toHaveBeenCalledWith(
      {
        effectiveFrom: saved.effectiveFrom,
        functionalThresholdPower: 245,
        maxHeartRate: 188,
        restingHeartRate: null
      },
      'saved'
    )

    // A new day is the start of that day.
    mockSave.mockClear()
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0])
    fireEvent.change(screen.getByLabelText('Applies from'), {
      target: { value: '2026-06-04' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save value' }))
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({
          effectiveFrom: new Date(2026, 5, 4).getTime()
        }),
        'saved'
      )
    )
  })

  it('sends an empty date as before every dated value', async () => {
    mockSave.mockResolvedValue({ ...HAND, id: 'added', effectiveFrom: 0 })
    mockGet.mockResolvedValue([HAND, NOW])
    render(<FitnessThresholdHistory initialEntries={[HAND, NOW]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add a past value' }))
    fireEvent.change(screen.getByLabelText('Max heart rate (bpm)'), {
      target: { value: '190' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save value' }))

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(
        {
          effectiveFrom: 0,
          functionalThresholdPower: null,
          maxHeartRate: 190,
          restingHeartRate: null
        },
        undefined
      )
    )
  })

  it('labels the oldest row as covering everything before the next date', () => {
    render(<FitnessThresholdHistory initialEntries={[HAND, NOW]} />)
    const [inUse, oldest] = rows()
    expect(inUse[0]).toMatch(/^From /)
    expect(oldest[0]).toMatch(/^Before .*2026$/)
  })

  it('will not add a value from tomorrow on with no history yet', () => {
    render(<FitnessThresholdHistory initialEntries={[]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add a past value' }))
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const pad = (value: number) => value.toString().padStart(2, '0')
    fireEvent.change(screen.getByLabelText('Applies from'), {
      target: {
        value: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`
      }
    })
    fireEvent.change(screen.getByLabelText('Functional threshold power (W)'), {
      target: { value: '235' }
    })

    expect(screen.getByRole('button', { name: 'Save value' })).toBeDisabled()
  })

  it('returns focus to "Add a past value" when the form closes', async () => {
    render(<FitnessThresholdHistory initialEntries={[EPOCH, NOW]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add a past value' }))
    expect(screen.getByLabelText('Applies from')).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add a past value' })
      ).toHaveFocus()
    )
  })

  it('returns focus to Remove when the remove dialog is cancelled', async () => {
    render(<FitnessThresholdHistory initialEntries={[EPOCH, HAND, NOW]} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Edit/ })[0])
    const remove = screen.getByRole('button', { name: 'Remove' })
    remove.focus()
    fireEvent.click(remove)
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel'
      })
    )

    await waitFor(() => expect(remove).toHaveFocus())
    expect(mockDelete).not.toHaveBeenCalled()
  })

  it('reads the list again when the zones form saves', async () => {
    mockGet.mockResolvedValue([EPOCH, NOW])
    const { rerender } = render(
      <FitnessThresholdHistory initialEntries={[]} refreshKey={0} />
    )
    expect(mockGet).not.toHaveBeenCalled()

    rerender(<FitnessThresholdHistory initialEntries={[]} refreshKey={1} />)
    await waitFor(() => expect(rows()).toHaveLength(2))
  })
})
