'use client'

import { Loader2, X } from 'lucide-react'
import type { FC } from 'react'

import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import type { CompareFileInfo } from '@/lib/services/fitness-files/compareFiles'
import { cn } from '@/lib/utils'
import {
  formatFitnessDistance,
  formatFitnessDuration
} from '@/lib/utils/fitness'

import type { CompareChartFile } from './CompareStreamsChart'
import { FileTile } from './CompareSummary'

/** Type · elapsed time · distance, the same line in the chips and Add recording. */
export const useFileMeta = () => (file: CompareFileInfo) =>
  [
    file.activityLabel,
    formatFitnessDuration(file.durationSeconds ?? undefined),
    formatFitnessDistance(file.distanceMeters ?? undefined)
  ]
    .filter(Boolean)
    .join(' · ')

interface Props {
  files: CompareFileInfo[]
  chartFiles: CompareChartFile[]
  baselineIndex: number
  /** Ids whose streams are still loading. */
  loadingIds: ReadonlySet<string>
  onMakeBaseline: (id: string) => void
  onRemove: (id: string) => void
}

/**
 * The recordings being compared: a chip each with its colour and letter, the
 * device that made it, and controls to make it the baseline or take it out.
 */
export const CompareFiles: FC<Props> = ({
  files,
  chartFiles,
  baselineIndex,
  loadingIds,
  onMakeBaseline,
  onRemove
}) => {
  const describe = useFileMeta()
  return (
    <ul
      aria-label="Recordings being compared"
      className={cn(
        'grid overflow-hidden rounded-lg border bg-background',
        files.length > 1 && 'sm:grid-cols-2'
      )}
    >
      {files.map((file, index) => {
        const chart = chartFiles[index]
        const isBaseline = index === baselineIndex
        return (
          <li
            key={file.id}
            className="-mt-px -ml-px flex min-w-0 gap-3 border-t border-l p-3"
          >
            <span
              className={cn('w-1 shrink-0 self-stretch', chart.colour.bg)}
              aria-hidden="true"
            />
            <FileTile file={chart} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">
                <span className="sr-only">{chart.letter}: </span>
                {file.label}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                {describe(file)}
              </p>
              {/* An untitled recording is labelled by its file name. */}
              {file.fileName !== file.label ? (
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {file.fileName}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {isBaseline && files.length > 1 ? (
                  <Badge tone="primary">Baseline</Badge>
                ) : null}
                {file.isPrimary ? <Badge>Primary</Badge> : null}
                {!file.hasMapData ? <Badge>No map</Badge> : null}
                {!isBaseline ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() => onMakeBaseline(file.id)}
                    aria-label={`Make ${chart.letter} the baseline`}
                  >
                    Make baseline
                  </Button>
                ) : null}
                {loadingIds.has(file.id) ? (
                  <Loader2
                    className="size-3.5 animate-spin text-muted-foreground"
                    aria-label={`Loading ${chart.letter}`}
                  />
                ) : null}
              </div>
            </div>
            {/* The last recording stays on the page. */}
            {files.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="-mt-1 -mr-1 shrink-0"
                aria-label={`Remove ${chart.letter}`}
                onClick={() => onRemove(file.id)}
              >
                <X />
              </Button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
