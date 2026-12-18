'use client'

import { FC, useState } from 'react'

import type { TrainingThresholdsEntry } from '@/lib/fitness/trainingLoad'
import type { TrainingZoneSettings } from '@/lib/fitness/trainingZones'

import { FitnessThresholdHistory } from './FitnessThresholdHistory'
import { FitnessTrainingZonesSettings } from './FitnessTrainingZonesSettings'

interface Props {
  initialZones: TrainingZoneSettings | null
  initialHistory: TrainingThresholdsEntry[]
}

/**
 * Fitness → Zones: the zones form, and under it the History of the values
 * that applied from each date. A zones save dates its values, so it has the
 * History read its list again.
 */
export const FitnessZonesView: FC<Props> = ({
  initialZones,
  initialHistory
}) => {
  const [historyKey, setHistoryKey] = useState(0)
  return (
    <>
      <FitnessTrainingZonesSettings
        initialZones={initialZones}
        onSaved={() => setHistoryKey((key) => key + 1)}
      />
      <FitnessThresholdHistory
        initialEntries={initialHistory}
        refreshKey={historyKey}
      />
    </>
  )
}
