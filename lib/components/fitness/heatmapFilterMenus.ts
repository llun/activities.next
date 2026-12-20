import { formatActivityTypeLabel } from '@/lib/services/fitness-files/activityPresentation'
import type { RouteHeatmapFilterOptions } from '@/lib/types/database/fitnessRouteHeatmap'

/** What the route heatmap's Sport and Year menus have picked. */
export interface HeatmapFilterSelection {
  /** A sport, or undefined for all sports. */
  activityType?: string
  /** A UTC calendar year, or null for all time. */
  year: number | null
}

export interface HeatmapFilterMenuOption {
  value: string
  label: string
}

/** The menu value of "All sports" and of "All time". */
export const ALL_FILTER_VALUE = ''

export const FULL_MAP_SELECTION: HeatmapFilterSelection = { year: null }

export const ALL_SPORTS_LABEL = 'All sports'
export const ALL_TIME_LABEL = 'All time'

export const isFilteredSelection = (
  selection: HeatmapFilterSelection
): boolean => selection.activityType !== undefined || selection.year !== null

/** The heatmap scope the API takes for a selection. */
export const selectionScope = (
  selection: HeatmapFilterSelection
): {
  activityType: string | undefined
  periodType: 'all_time' | 'yearly'
  periodKey: string
} =>
  selection.year === null
    ? {
        activityType: selection.activityType,
        periodType: 'all_time',
        periodKey: 'all'
      }
    : {
        activityType: selection.activityType,
        periodType: 'yearly',
        periodKey: String(selection.year)
      }

const newestFirst = (years: readonly number[]): number[] =>
  [...new Set(years)].sort((a, b) => b - a)

/**
 * The Sport menu: All sports, then each sport with routes in the picked year
 * (every sport with routes when no year is picked), in the order the options
 * give them.
 */
export const sportMenuOptions = (
  options: RouteHeatmapFilterOptions,
  year: number | null
): HeatmapFilterMenuOption[] => [
  { value: ALL_FILTER_VALUE, label: ALL_SPORTS_LABEL },
  ...options.sports
    .filter((sport) => year === null || sport.years.includes(year))
    .map((sport) => ({
      value: sport.activityType,
      label: formatActivityTypeLabel(sport.activityType)
    }))
]

/**
 * The Year menu: All time, then each year with routes of the picked sport
 * (of any sport when none is picked), newest first.
 */
export const yearMenuOptions = (
  options: RouteHeatmapFilterOptions,
  activityType: string | undefined
): HeatmapFilterMenuOption[] => {
  const years =
    activityType === undefined
      ? options.years
      : (options.sports.find((sport) => sport.activityType === activityType)
          ?.years ?? [])
  return [
    { value: ALL_FILTER_VALUE, label: ALL_TIME_LABEL },
    ...newestFirst(years).map((year) => ({
      value: String(year),
      label: String(year)
    }))
  ]
}
