import { FitnessFile } from '@/lib/types/database/fitnessFile'

export interface FitnessOverlapActivity {
  id: string
  startTimeMs: number
  durationSeconds: number
}

/**
 * Recent-file window scanned for a same-ride sibling. One ride recorded on two
 * devices arrives as two activities moments apart, so the sibling is always
 * among the actor's most recent files.
 */
export const OVERLAP_CONTEXT_SCAN_LIMIT = 200

type OverlapContextFile = Pick<
  FitnessFile,
  'id' | 'actorId' | 'statusId' | 'activityStartTime' | 'totalDurationSeconds'
>

/**
 * Picks the actor's other fitness files that ALREADY own a status and sit near
 * this activity in time — the same-ride candidates. This only narrows the field;
 * the >=80% overlap decision belongs to `groupFitnessActivitiesByOverlap` via
 * importFitnessFilesJob, which uses these as `overlapFitnessFileIds` to merge a
 * file into an existing post instead of creating a duplicate one.
 */
export const getOverlapContextFitnessFileIds = ({
  actorId,
  fitnessFileId,
  activityStartTime,
  activityDurationSeconds,
  files
}: {
  actorId: string
  fitnessFileId: string
  activityStartTime?: number
  activityDurationSeconds: number
  files: OverlapContextFile[]
}) => {
  const sameActorFiles = files.filter(
    (
      file
    ): file is OverlapContextFile & {
      statusId: string
      activityStartTime: number
      totalDurationSeconds: number
    } =>
      file.actorId === actorId &&
      file.id !== fitnessFileId &&
      typeof file.statusId === 'string' &&
      typeof file.activityStartTime === 'number' &&
      typeof file.totalDurationSeconds === 'number' &&
      file.totalDurationSeconds > 0
  )

  if (
    typeof activityStartTime !== 'number' ||
    !Number.isFinite(activityStartTime) ||
    activityDurationSeconds <= 0
  ) {
    return sameActorFiles.map((file) => file.id)
  }

  // Keep overlap candidates close to the new activity's start time.
  const shortPeriodWindowMs = Math.max(
    activityDurationSeconds * 1000 * 2,
    60 * 60 * 1000
  )

  return sameActorFiles
    .filter((file) => {
      const existingStartTime = file.activityStartTime
      return (
        Math.abs(existingStartTime - activityStartTime) <= shortPeriodWindowMs
      )
    })
    .map((file) => file.id)
}

const getOverlapDurationMs = (
  first: FitnessOverlapActivity,
  second: FitnessOverlapActivity
) => {
  const firstDurationMs = Math.max(0, first.durationSeconds) * 1000
  const secondDurationMs = Math.max(0, second.durationSeconds) * 1000

  if (firstDurationMs <= 0 || secondDurationMs <= 0) {
    return 0
  }

  const firstEnd = first.startTimeMs + firstDurationMs
  const secondEnd = second.startTimeMs + secondDurationMs
  const overlapStart = Math.max(first.startTimeMs, second.startTimeMs)
  const overlapEnd = Math.min(firstEnd, secondEnd)
  return Math.max(0, overlapEnd - overlapStart)
}

/**
 * Two recordings are the same activity when they overlap in time for at least
 * this share of the SHORTER one. The one rule every import, the "Add to a
 * matching post" upload and the activity page's "Add recording" share, so the
 * page can quote it when it refuses a file.
 */
export const SAME_ACTIVITY_OVERLAP_THRESHOLD = 0.8

/** The time two recordings share, as a share (0 to 1) of the shorter one. */
export const getOverlapRatio = (
  first: FitnessOverlapActivity,
  second: FitnessOverlapActivity
) => {
  const overlapDuration = getOverlapDurationMs(first, second)

  if (overlapDuration <= 0) {
    return 0
  }

  const shortestDuration =
    Math.min(first.durationSeconds, second.durationSeconds) * 1000
  return overlapDuration / shortestDuration
}

/**
 * Picks the existing post that new recordings join when their overlap group
 * reaches more than one post.
 *
 * Grouping is transitive and measured against the SHORTER recording, so one
 * long recording can chain several existing posts into a group: a two-hour
 * trainer recording fully covers both a three-minute warm-up route and the
 * main route ridden after it, at 100% each. The recordings join the post they
 * share the most time with — for each recording, its largest overlap with any
 * file of that post, summed over the recordings — and a tie goes to the post
 * listed first. `candidates` must therefore be in the caller's preference
 * order (the import job's activity-start order). Returns null when there is no
 * candidate. Call it with a single activity for one recording's own pick.
 */
export const selectMostOverlappingStatusId = ({
  activities,
  candidates
}: {
  activities: FitnessOverlapActivity[]
  candidates: (FitnessOverlapActivity & { statusId: string })[]
}): string | null => {
  const scoreByStatusId = new Map<string, number>()
  for (const candidate of candidates) {
    if (scoreByStatusId.has(candidate.statusId)) continue
    const statusFiles = candidates.filter(
      (file) => file.statusId === candidate.statusId
    )
    scoreByStatusId.set(
      candidate.statusId,
      activities.reduce(
        (sum, activity) =>
          sum +
          Math.max(
            0,
            ...statusFiles.map((file) => getOverlapDurationMs(activity, file))
          ),
        0
      )
    )
  }

  let selected: string | null = null
  let selectedScore = -1
  for (const [statusId, score] of scoreByStatusId) {
    if (score > selectedScore) {
      selected = statusId
      selectedScore = score
    }
  }
  return selected
}

/**
 * Assigns each new recording to the existing post IT overlaps most (its largest
 * overlap with any file of that post, a tie going to the earliest candidate).
 * A recording that has no overlap at all with any candidate's file — it reached
 * the group only through another new recording — follows the post the combined score of all
 * the new recordings picks. The value is null only when there is no candidate.
 */
export const assignActivitiesToStatusIds = ({
  activities,
  candidates
}: {
  activities: FitnessOverlapActivity[]
  candidates: (FitnessOverlapActivity & { statusId: string })[]
}): Map<string, string | null> => {
  const combinedStatusId = selectMostOverlappingStatusId({
    activities,
    candidates
  })
  return new Map(
    activities.map((activity) => [
      activity.id,
      candidates.some(
        (candidate) => getOverlapDurationMs(activity, candidate) > 0
      )
        ? selectMostOverlappingStatusId({ activities: [activity], candidates })
        : combinedStatusId
    ])
  )
}

class UnionFind {
  private readonly parent: number[]
  private readonly rank: number[]

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index)
    this.rank = Array.from({ length: size }, () => 0)
  }

  find(index: number): number {
    if (this.parent[index] !== index) {
      this.parent[index] = this.find(this.parent[index])
    }

    return this.parent[index]
  }

  union(first: number, second: number): void {
    const firstRoot = this.find(first)
    const secondRoot = this.find(second)

    if (firstRoot === secondRoot) return

    if (this.rank[firstRoot] < this.rank[secondRoot]) {
      this.parent[firstRoot] = secondRoot
      return
    }

    if (this.rank[firstRoot] > this.rank[secondRoot]) {
      this.parent[secondRoot] = firstRoot
      return
    }

    this.parent[secondRoot] = firstRoot
    this.rank[firstRoot] += 1
  }
}

export const groupFitnessActivitiesByOverlap = (
  activities: FitnessOverlapActivity[],
  threshold = SAME_ACTIVITY_OVERLAP_THRESHOLD
): FitnessOverlapActivity[][] => {
  if (activities.length === 0) {
    return []
  }

  const unionFind = new UnionFind(activities.length)

  for (let firstIndex = 0; firstIndex < activities.length; firstIndex += 1) {
    for (
      let secondIndex = firstIndex + 1;
      secondIndex < activities.length;
      secondIndex += 1
    ) {
      const ratio = getOverlapRatio(
        activities[firstIndex],
        activities[secondIndex]
      )
      if (ratio >= threshold) {
        unionFind.union(firstIndex, secondIndex)
      }
    }
  }

  const groupedByRoot = new Map<number, FitnessOverlapActivity[]>()
  activities.forEach((activity, index) => {
    const root = unionFind.find(index)
    const existing = groupedByRoot.get(root) ?? []
    existing.push(activity)
    groupedByRoot.set(root, existing)
  })

  return [...groupedByRoot.values()]
    .map((group) =>
      group.sort((first, second) => {
        if (first.startTimeMs === second.startTimeMs) {
          return first.id.localeCompare(second.id)
        }
        return first.startTimeMs - second.startTimeMs
      })
    )
    .sort((first, second) => {
      const firstStart = first[0]?.startTimeMs ?? Number.MAX_SAFE_INTEGER
      const secondStart = second[0]?.startTimeMs ?? Number.MAX_SAFE_INTEGER
      return firstStart - secondStart
    })
}

/** Why a recording a post already has is refused, on both upload paths. */
export const DUPLICATE_RECORDING_MESSAGE =
  'This recording is already on this activity'

/** The `importError` of an upload refused as a duplicate; never retried. */
export const DUPLICATE_RECORDING_IMPORT_ERROR = `${DUPLICATE_RECORDING_MESSAGE}.`

export interface FitnessRecordingIdentity {
  startTimeMs: number
  durationSeconds: number
  deviceName?: string | null
  deviceManufacturer?: string | null
}

const RECORDING_IDENTITY_TOLERANCE_MS = 1000

const normalizeDevicePart = (value?: string | null) =>
  (value ?? '').trim().toLowerCase()

/**
 * Whether two recordings are the same one uploaded twice: the same start and
 * length (to the second) on the same device. Device names are compared as
 * written by the parser, so a Strava-built file and the device's own FIT
 * (which name the device differently) are two recordings, never a duplicate.
 */
export const isSameRecording = (
  first: FitnessRecordingIdentity,
  second: FitnessRecordingIdentity
) =>
  Math.abs(first.startTimeMs - second.startTimeMs) <=
    RECORDING_IDENTITY_TOLERANCE_MS &&
  Math.abs(first.durationSeconds - second.durationSeconds) * 1000 <=
    RECORDING_IDENTITY_TOLERANCE_MS &&
  normalizeDevicePart(first.deviceName) ===
    normalizeDevicePart(second.deviceName) &&
  normalizeDevicePart(first.deviceManufacturer) ===
    normalizeDevicePart(second.deviceManufacturer)
