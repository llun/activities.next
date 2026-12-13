/**
 * The profile's name for the Mute, Block and Report dialog titles: its display
 * name without its custom emoji shortcodes (a title is plain text), else its
 * username. Only the shortcodes the actor's emoji tags define are removed, so
 * a name like "Open 10:30:00" stays as it is.
 */
export const getProfileDialogName = (
  name: string | null | undefined,
  emojiTags: { name: string }[],
  fallback: string
): string => {
  let text = name ?? ''
  for (const { name: tagName } of emojiTags) {
    const bare = tagName.replace(/^:|:$/g, '')
    if (bare) text = text.replaceAll(`:${bare}:`, '')
  }
  return text.replace(/\s+/g, ' ').trim() || fallback
}
