/**
 * The fitness overview's `?activity=` filter, spelled once.
 *
 * The filter lives in the URL rather than in dashboard state so the
 * recent-activities list is narrowed by the same server query that builds it —
 * a client-side filter over the five already-fetched posts would show whichever
 * of them happened to match, not the five most recent of that type. That splits
 * the contract across three files (the page reads it, the Activities table
 * links to it, the chip clears it), two of which are Server Components and one
 * a Client Component, so it belongs in a plain module all three can import.
 */

const ACTIVITY_FILTER_PARAM = 'activity'
const SEARCH_QUERY_PARAM = 'q'
const SHOW_PARAM = 'show'

/** How many recent activities the overview starts with. */
export const RECENT_ACTIVITIES_LIMIT = 5
/** How many more each "Show more" adds. */
const RECENT_ACTIVITIES_STEP = 10
/** The most one page loads; older activities are found by sport or search. */
export const RECENT_ACTIVITIES_MAX = 100

const FITNESS_OVERVIEW_PATH = '/fitness'

/**
 * The `?activity=` value as it arrived, or `undefined` when the param is absent
 * or blank. A repeated param takes the FIRST value.
 *
 * This is the raw request, not the filter — nothing here has checked that the
 * value names anything. `resolveActivityTypeFilter` below is what turns it into
 * one, and every caller must go through that.
 */
export const readActivityTypeParam = (
  params: Record<string, string | string[] | undefined>
): string | undefined => {
  const value = params[ACTIVITY_FILTER_PARAM]
  const activityType = Array.isArray(value) ? value[0] : value
  return activityType ? activityType : undefined
}

/**
 * The activity type the page will actually filter by: the requested value if it
 * names one of the actor's own stored types, and otherwise `undefined` — the
 * unfiltered overview.
 *
 * A search param is attacker-controlled and reaches two places that cannot
 * defend themselves. It is rendered as prose ("No recent <label> activities
 * have been posted.") and as the clear chip's text and `aria-label`, so an
 * unchecked value lets a crafted link put arbitrary words on the victim's own
 * signed-in page in the instance's own voice — the same reflected-copy shape
 * `REVIEW.md` documents for the auth error page. And it is compared against
 * `fitness_files.activityType`, where a value no row can hold is at best a
 * guaranteed miss and at worst an error (PostgreSQL rejects a NUL byte in a
 * text comparison, turning a junk URL into a 500).
 *
 * Matching against the actor's own list answers both at once, and needs no
 * length or character rules that could drift from the column: a value that
 * names no stored type is simply not a filter. `getDistinctActivityTypesForActor`
 * applies the same completed/primary/not-deleted predicate as the
 * recent-activities query, so the accepted set is exactly the set of rows that
 * query could return — and exactly the set the Activities table links to.
 */
export const resolveActivityTypeFilter = (
  requestedActivityType: string | undefined,
  availableActivityTypes: string[]
): string | undefined =>
  requestedActivityType &&
  availableActivityTypes.includes(requestedActivityType)
    ? requestedActivityType
    : undefined

/**
 * Where an activity row's name links. Clicking the row already filtered to
 * clears the filter, so one control both applies and removes it — the same
 * toggle the chip beside "Recent activities" offers.
 */
export const getActivityFilterHref = (
  activityType: string,
  isSelected: boolean,
  query?: string
): string => {
  const trimmed = query?.trim()
  const params = [
    ...(isSelected
      ? []
      : [`${ACTIVITY_FILTER_PARAM}=${encodeURIComponent(activityType)}`]),
    ...(trimmed ? [`${SEARCH_QUERY_PARAM}=${encodeURIComponent(trimmed)}`] : [])
  ]
  return params.length > 0
    ? `${FITNESS_OVERVIEW_PATH}?${params.join('&')}`
    : FITNESS_OVERVIEW_PATH
}

/**
 * How many recent activities `?show=` asks for: a whole number between the
 * first step and the most a page loads, or the first step for anything else.
 */
export const readRecentLimitParam = (
  params: Record<string, string | string[] | undefined>
): number => {
  const value = params[SHOW_PARAM]
  const requested = Array.isArray(value) ? value[0] : value
  if (!requested || !/^\d{1,6}$/.test(requested)) return RECENT_ACTIVITIES_LIMIT
  return Math.min(
    Math.max(Number(requested), RECENT_ACTIVITIES_LIMIT),
    RECENT_ACTIVITIES_MAX
  )
}

/** The overview address showing one more step than `limit` activities. */
export const getShowMoreHref = (
  currentParams: { toString(): string },
  limit: number
): string => {
  const params = new URLSearchParams(currentParams.toString())
  params.set(
    SHOW_PARAM,
    `${Math.min(limit + RECENT_ACTIVITIES_STEP, RECENT_ACTIVITIES_MAX)}`
  )
  return `${FITNESS_OVERVIEW_PATH}?${params.toString()}`
}

/** Where the chip beside "Recent activities" goes: the unfiltered overview. */
export const CLEAR_ACTIVITY_FILTER_HREF = FITNESS_OVERVIEW_PATH

/**
 * The fitness overview address with `?q=` updated, preserving `?activity=` and
 * any other active search params but `?show=`: new results start from the top.
 */
export const getFitnessSearchHref = (
  currentParams: { toString(): string },
  nextQuery: string
): string => {
  const params = new URLSearchParams(currentParams.toString())
  const trimmed = nextQuery.trim()
  if (trimmed) {
    params.set(SEARCH_QUERY_PARAM, trimmed)
  } else {
    params.delete(SEARCH_QUERY_PARAM)
  }
  params.delete(SHOW_PARAM)
  const search = params.toString()
  return search ? `${FITNESS_OVERVIEW_PATH}?${search}` : FITNESS_OVERVIEW_PATH
}

/** Clears `?q=` while keeping `?activity=` when one is active. */
export const getClearSearchHref = (activityType?: string): string =>
  activityType
    ? `${FITNESS_OVERVIEW_PATH}?${ACTIVITY_FILTER_PARAM}=${encodeURIComponent(activityType)}`
    : FITNESS_OVERVIEW_PATH

/** Clears `?activity=` while keeping `?q=` when one is active. */
export const getClearActivityFilterHref = (query?: string): string => {
  const trimmed = query?.trim()
  return trimmed
    ? `${FITNESS_OVERVIEW_PATH}?${SEARCH_QUERY_PARAM}=${encodeURIComponent(trimmed)}`
    : CLEAR_ACTIVITY_FILTER_HREF
}
