'use client'

import { Loader2, X } from 'lucide-react'
import Link from 'next/link'
import type { FC } from 'react'

import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { useHasHydrated } from '@/lib/hooks/useHasHydrated'
import type { CompareFileInfo } from '@/lib/services/fitness-files/compareFiles'
import { cn } from '@/lib/utils'
import { formatFitnessDuration } from '@/lib/utils/fitness'

import type { CompareChartFile } from './CompareStreamsChart'
import { FileTile } from './CompareSummary'
import { formatFileDate } from './compareFormat'

/** Date · type · duration · device, the same line in the chips and the picker. */
export const useFileMeta = () => {
  const hasHydrated = useHasHydrated()
  return (file: CompareFileInfo) =>
    [
      formatFileDate(file.startTime, hasHydrated),
      file.activityLabel,
      formatFitnessDuration(file.durationSeconds ?? undefined),
      file.deviceName
    ]
      .filter(Boolean)
      .join(' · ')
}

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
 * The files being compared: a chip each with its colour and letter, what it
 * is, and controls to make it the baseline or take it out.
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
      aria-label="Activities being compared"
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
                {file.statusPath ? (
                  <Link
                    href={file.statusPath}
                    prefetch={false}
                    className="hover:underline"
                  >
                    {file.title}
                  </Link>
                ) : (
                  file.title
                )}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                {describe(file)}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {file.fileName}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {isBaseline && files.length > 1 ? (
                  <Badge tone="primary">Baseline</Badge>
                ) : null}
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
          </li>
        )
      })}
    </ul>
  )
}
