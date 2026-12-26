// The one rule that turns a subject name into a hashtag. Pure (no server
// imports) so the server, which appends the tags to a post, and the client,
// which shows the same tags, can never disagree.

// A hashtag longer than this is a sentence, not a tag.
const MAX_HASHTAG_LENGTH = 100

/**
 * "Common Kingfisher" -> "CommonKingfisher"; "Eurasian Eagle-Owl" ->
 * "EurasianEagleOwl"; "Côte d'Ivoire" -> "CoteDIvoire". The tag stays ASCII,
 * although a typed hashtag may use any script: posts already carry these tags
 * and the gallery pages link by them. Returns null for a name with no ASCII
 * letter in it (one written in another script), which gets no hashtag.
 */
export const toSubjectHashtag = (subjectName: string): string | null => {
  const words = subjectName
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
  const tag = words
    .map((word) => {
      const rest = word.slice(1)
      // Leave "McCown" alone, but tame an all-caps "KINGFISHER".
      const tamedRest = rest === rest.toUpperCase() ? rest.toLowerCase() : rest
      return word.charAt(0).toUpperCase() + tamedRest
    })
    .join('')
    .slice(0, MAX_HASHTAG_LENGTH)

  return /[A-Za-z]/.test(tag) ? tag : null
}

/**
 * "Alcedo atthis" -> "AlcedoAtthis". Only a binomial gets a tag: the first two
 * words of the scientific name (so "Alcedo atthis bengalensis" and "Alcedo
 * atthis (Linnaeus, 1758)" both tag the species) must each be plain letters.
 * A genus alone, a hybrid mark ("Quercus × rosacea") or "sp." gets none.
 */
export const toScientificHashtag = (scientificName: string): string | null => {
  const words = scientificName.trim().split(/\s+/)
  if (words.length < 2) return null
  const [genus, epithet] = words
  if (!/^[A-Z][a-z]+$/.test(genus)) return null
  if (!/^[a-z][a-z-]*$/.test(epithet) || epithet === 'sp') return null
  return toSubjectHashtag(`${genus} ${epithet}`)
}
