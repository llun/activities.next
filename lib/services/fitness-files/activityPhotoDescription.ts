import { isSportKey, normalizeStoredActivityType } from './sportTypes'

const getSportNoun = (activityType?: string | null): string | null => {
  const type = normalizeStoredActivityType(activityType)
  if (type === 'swim') return 'swim'
  if (!type || !isSportKey(type)) return null
  if (type === 'walk' || type === 'hike') return type
  return type === 'run' || type === 'trail_run' ? 'run' : 'ride'
}

/**
 * The description (alt text) of a photo that came with an imported activity:
 * the activity's name, else its sport ("Photo from a run"). Never the photo's
 * file name or its id, which say nothing to someone who cannot see it.
 */
export const getActivityPhotoDescription = ({
  activityName,
  activityType
}: {
  activityName?: string | null
  /** The sport, stored or as the provider spells it. */
  activityType?: string | null
}): string => {
  const name = activityName?.trim()
  if (name) return name
  const sport = getSportNoun(activityType)
  return sport ? `Photo from a ${sport}` : 'Photo from an activity'
}
