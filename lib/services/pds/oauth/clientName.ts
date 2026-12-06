/** The longest app name the sign-in screen and Signed-in apps show. */
const CLIENT_NAME_MAX = 64

// Control and format characters (zero-width, direction-changing and the
// like): a name like "Pebble\u202Eelpmaxe" would draw text that is not what it
// says.
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}]/gu

/**
 * An app's own `client_name`, made safe to show: hidden and direction-changing
 * characters removed, spaces collapsed, at most 64 characters, and its address
 * when nothing is left. The name is the app's claim; the address shown beside
 * it is what the person checks.
 */
export const displayClientName = (
  name: string | null | undefined,
  host: string
): string => {
  const clean = (name ?? '')
    .replace(/\s+/g, ' ')
    .replace(HIDDEN_CHARACTERS, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  if (!clean) return host
  const characters = Array.from(clean)
  return characters.length > CLIENT_NAME_MAX
    ? `${characters
        .slice(0, CLIENT_NAME_MAX - 1)
        .join('')
        .trimEnd()}…`
    : clean
}
