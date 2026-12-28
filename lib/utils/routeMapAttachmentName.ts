/**
 * The alt text a generated route map starts with. It is only alt text, never
 * how the map is recognised: an edit may change it. A post shows it as no
 * caption (it would say "map" under a map); alt text the owner wrote shows.
 */
export const ROUTE_MAP_ATTACHMENT_NAME = 'Activity route map'

/**
 * The plain-words alt text a ride's generated map gets
 * (`buildRideRouteMapAltText`). Like the default name it is ours, not the
 * owner's, so a post shows it only as alt text, never as a caption.
 */
const RIDE_ROUTE_MAP_ALT_TEXT =
  /^Route map of a \d+\.\d+ km ride( with \d+ m of climbing)?$/

export const isGeneratedRouteMapName = (name: string | undefined) =>
  name === ROUTE_MAP_ATTACHMENT_NAME ||
  (name !== undefined && RIDE_ROUTE_MAP_ALT_TEXT.test(name))

/**
 * Whether media in an edit revision is a generated route map. The name is only
 * for revisions stored before attachments carried the flag.
 */
export const isRouteMapAttachment = (attachment: {
  isRouteMap?: boolean
  name?: string
}) => Boolean(attachment.isRouteMap) || isGeneratedRouteMapName(attachment.name)
