/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  getFitnessThresholdHistory,
  updateFitnessGeneralSettings
} from '@/lib/client'

import { FitnessZonesView } from './FitnessZonesView'

vi.mock('@/lib/client', () => ({
  updateFitnessGeneralSettings: vi.fn(),
  getFitnessThresholdHistory: vi.fn(),
  saveFitnessThresholdHistoryEntry: vi.fn(),
  deleteFitnessThresholdHistoryEntry: vi.fn()
}))

const mockUpdate = vi.mocked(updateFitnessGeneralSettings)
const mockGet = vi.mocked(getFitnessThresholdHistory)

describe('FitnessZonesView', () => {
  it('reads the History again after the zones save', async () => {
    mockUpdate.mockResolvedValue({
      ok: true,
      data: {
        maxHeartRate: 186,
        restingHeartRate: null,
        functionalThresholdPower: 270
      }
    } as Awaited<ReturnType<typeof updateFitnessGeneralSettings>>)
    mockGet.mockResolvedValue([
      {
        id: 'now',
        effectiveFrom: Date.now(),
        functionalThresholdPower: 270,
        maxHeartRate: 186,
        restingHeartRate: null,
        source: 'settings'
      }
    ])
    render(
      <FitnessZonesView
        initialZones={{
          maxHeartRate: 186,
          restingHeartRate: null,
          functionalThresholdPower: 260
        }}
        initialHistory={[]}
      />
    )
    expect(mockGet).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/^Functional threshold power/), {
      target: { value: '270' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save zones' }))

    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))
    expect((await screen.findAllByText('In use now'))[0]).toBeInTheDocument()
  })
})
