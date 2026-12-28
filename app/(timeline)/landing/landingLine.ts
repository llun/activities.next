import { DEFAULT_SERVER_DESCRIPTION } from '@/lib/services/domains/domainDisplayName'

/** What people share here. */
const getContents = (hasFitness: boolean) =>
  hasFitness ? 'Posts and fitness activity' : 'Posts and photos'

/** The front page's own sentence. A paid domain is nobody's own server. */
export const getLandingLine = ({
  hasFitness,
  isPaid
}: {
  hasFitness: boolean
  isPaid: boolean
}): string =>
  `${getContents(hasFitness)}${isPaid ? '' : ', on a server you own'}.`

/** The same for a page nobody named, seen away from it: it says where. */
export const getLandingLineFor = (
  domain: string,
  hasFitness: boolean
): string => `${getContents(hasFitness)} on ${domain}.`

/** A description somebody wrote; '' for none and for the built-in one. */
export const getWrittenDescription = (description: string): string => {
  const written = description.trim()
  return written === DEFAULT_SERVER_DESCRIPTION ? '' : written
}
