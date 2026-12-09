const UUID_USERNAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const getActorDomain = (actorId: string) => {
  try {
    return new URL(actorId).host
  } catch {
    return actorId
  }
}

// The last path segment of an actor id, percent-decoded. A remote server picks
// its own actor ids, so the segment may not be valid UTF-8 once decoded
// (`%FF`); `decodeURIComponent` throws on that, and this runs while rendering
// every post by the actor, so it falls back to the raw segment instead.
const decodeActorIdSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export const getActorIdUsername = (actorId: string) =>
  decodeActorIdSegment(actorId.split('/').filter(Boolean).pop() || actorId)
    .replace(/^@+/, '')
    .trim()

export const isOpaqueActorUsernameValue = (username: string) =>
  username.startsWith('did:') || UUID_USERNAME_PATTERN.test(username)

export const isOpaqueActorUsername = (actorId: string, username: string) => {
  const actorIdUsername = getActorIdUsername(actorId)
  return username === actorIdUsername && isOpaqueActorUsernameValue(username)
}
