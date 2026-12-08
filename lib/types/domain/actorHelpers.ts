import type { Actor, ActorProfile } from '@/lib/types/domain/actor'

export const getMention = (actor: ActorProfile, withDomain = false) => {
  if (!withDomain) {
    return `@${actor.username}`
  }

  return `@${actor.username}@${actor.domain}`
}

export const getActorURL = (actor: Actor, withDomain = false) => {
  return `https://${actor.domain}/${getMention(actor, withDomain)}`
}

export const getMentionDomainFromActorID = (actorId: string) => {
  const url = new URL(actorId)
  return `@${url.hostname}`
}

export const getMentionFromActorID = (actorId: string, withDomain = false) => {
  try {
    // This method assume that all actor id has a username in the end,
    // however this might not be true especially for Misskey.io that use
    // random id in the actor id instead of username.
    const id = actorId.split('/').pop()
    if (!withDomain) {
      return `@${id}`
    }

    return `@${id}${getMentionDomainFromActorID(actorId)}`
  } catch {
    // Not logged here: this module is imported by client components, and
    // pulling the pino logger in would ship it to the browser. A malformed id
    // degrades to the raw id.
    return actorId
  }
}
