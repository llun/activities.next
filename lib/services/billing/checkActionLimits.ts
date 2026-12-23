import { NextRequest } from 'next/server'

import {
  APP_RATE_LIMIT_KEY_PREFIX,
  type RateLimitConsumeResult
} from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { appRateLimitKey } from '@/lib/services/auth/routeRateLimits'
import { markdownToBlueskyPlainText } from '@/lib/services/bluesky/crosspostText'
import {
  findBlueskyHandles,
  normalizeBlueskyMentions
} from '@/lib/services/bluesky/richText'
import { getDirectThreadRecipients } from '@/lib/services/statuses/directThreadRecipients'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { BLUESKY_DOMAIN } from '@/lib/utils/blueskyId'
import {
  type MastodonVisibility,
  getStatusVisibility
} from '@/lib/utils/getVisibility'
import { HttpMethod } from '@/lib/utils/http-headers'
import { apiResponse } from '@/lib/utils/response'
import {
  MENTION_GLOBAL_REGEX,
  convertMarkdownText
} from '@/lib/utils/text/convertMarkdownText'
import { sanitizeText } from '@/lib/utils/text/sanitizeText'

import {
  type ActionLimits,
  type LimitWindow,
  getPlanActionLimits
} from './actionLimits'
import { NEW_ACCOUNT_POSTS, getTrustLevel } from './trustLevel'

// Enforces the action limits of an account's plan, at the API routes a person
// acts through. Imports (following lists, account archives, Strava, fitness
// files) do not pass here, so bringing a history along is not posting it.
// Every check answers null for an account without a plan, after one read.

/** Why an action was refused, in the words the person reads. */
export type ActionLimitRefusal = {
  error: string
  // Set when trying again later can work.
  retry: { afterSeconds: number; limit: number; resetAt: number } | null
}

type LimitContext = {
  database: Database
  actor: Actor
  accountId: string
  accountCreatedAt: number
  limits: ActionLimits
  now: number
}

/** The limits of the account behind `actor`; null when it is on no plan. */
const getLimitContext = async (
  database: Database,
  actor: Actor,
  now: number
): Promise<LimitContext | null> => {
  const { account } = actor
  if (!account) return null
  const subscription = await database.getBillingSubscription({
    accountId: account.id
  })
  if (!subscription) return null

  const [postCount, sanctionedAt] = await Promise.all([
    database.countActorPosts({ actorId: actor.id, limit: NEW_ACCOUNT_POSTS }),
    database.getLatestSanctionAt({ accountId: account.id })
  ])
  const trustLevel = getTrustLevel(
    {
      accountCreatedAt: account.createdAt,
      emailVerified: account.emailVerified,
      postCount,
      paidPeriods: subscription.paidPeriods,
      sanctionedAt
    },
    now
  )
  return {
    database,
    actor,
    accountId: account.id,
    accountCreatedAt: account.createdAt,
    limits: getPlanActionLimits(subscription.plan, trustLevel),
    now
  }
}

const describeWindow = (windowMs: number): string => {
  const minutes = windowMs / 60_000
  if (minutes < 60) return `${minutes} minutes`
  const hours = minutes / 60
  if (hours === 1) return 'hour'
  return hours === 24 ? 'day' : `${hours} hours`
}

// `cost` uses of the action `bucket` counts, named by `noun` in a refusal.
type Spending = {
  bucket: string
  noun: string
  windows: LimitWindow[]
  cost?: number
}

/**
 * Counts every spending in each of its windows, or none of them when one does
 * not fit: a refused action uses nothing up. The key names the window's length
 * and not its limit, so what an account used still counts when its trust level
 * changes.
 */
const spend = async (
  { database, accountId, now }: LimitContext,
  spendings: Spending[]
): Promise<ActionLimitRefusal | null> => {
  const hits = spendings.flatMap(({ bucket, noun, windows, cost = 1 }) =>
    windows.map(({ limit, windowMs }) => ({
      noun,
      limit,
      windowMs,
      cost,
      key: appRateLimitKey(`plan-${bucket}-${windowMs / 60_000}m`, accountId)
    }))
  )
  const spendAll = async (
    spendOne: (hit: (typeof hits)[number]) => Promise<RateLimitConsumeResult>
  ): Promise<ActionLimitRefusal | null> => {
    for (const hit of hits) {
      const result = await spendOne(hit)
      if (result.allowed) continue
      return {
        error: `You can ${hit.noun} up to ${hit.limit} times per ${describeWindow(hit.windowMs)}. Try again later.`,
        retry: {
          afterSeconds: result.retryAfterSeconds,
          limit: hit.limit,
          resetAt: result.resetAt
        }
      }
    }
    return null
  }
  return (
    (await spendAll(({ key, limit, windowMs, cost }) =>
      database.checkRateLimit({ key, limit, windowMs, cost, now })
    )) ??
    // Still able to refuse: another request may have spent the rest meanwhile.
    (await spendAll(({ key, limit, windowMs, cost }) =>
      database.consumeRateLimit({
        key,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit,
        windowMs,
        cost,
        now
      })
    ))
  )
}

/** A new boost, like or reaction: one that exists already is no action. */
export const checkInteractionLimit = async (
  database: Database,
  actor: Actor,
  now: number = Date.now()
): Promise<ActionLimitRefusal | null> => {
  const context = await getLimitContext(database, actor, now)
  if (!context) return null
  return spend(context, [
    {
      bucket: 'interaction',
      noun: 'like, boost and react',
      windows: context.limits.interactions
    }
  ])
}

export const checkMediaUploadLimit = async (
  database: Database,
  actor: Actor,
  files: number = 1,
  now: number = Date.now()
): Promise<ActionLimitRefusal | null> => {
  if (files === 0) return null
  const context = await getLimitContext(database, actor, now)
  if (!context) return null
  return spend(context, [
    {
      bucket: 'media',
      noun: 'upload media',
      windows: context.limits.mediaUploads,
      cost: files
    }
  ])
}

const checkFollowing = async ({
  database,
  actor,
  limits
}: LimitContext): Promise<ActionLimitRefusal | null> => {
  const { base, perFollower } = limits.following
  // A request nobody answered yet counts like the follow it may become.
  const [accepted, requested] = await Promise.all([
    database.getActorFollowingCount({ actorId: actor.id }),
    database.countSentFollowRequests({ actorId: actor.id })
  ])
  const following = accepted + requested
  if (following < base) return null
  const followers = perFollower
    ? await database.getActorFollowersCount({ actorId: actor.id })
    : 0
  const limit = Math.max(base, Math.floor(followers * perFollower))
  return following < limit
    ? null
    : { error: `You can follow up to ${limit} people.`, retry: null }
}

// Changing the settings of a follow that exists is not limited.
const getNewFollowContext = async (
  database: Database,
  actor: Actor,
  targetActorId: string,
  now: number
): Promise<LimitContext | null> => {
  const context = await getLimitContext(database, actor, now)
  if (!context) return null
  const existing = await database.getAcceptedOrRequestedFollow({
    actorId: actor.id,
    targetActorId
  })
  return existing ? null : context
}

/** An imported follow: only the cap on how many people a profile follows. */
export const checkFollowingTotal = async (
  database: Database,
  actor: Actor,
  targetActorId: string,
  now: number = Date.now()
): Promise<ActionLimitRefusal | null> => {
  const context = await getNewFollowContext(database, actor, targetActorId, now)
  return context && checkFollowing(context)
}

export const checkFollowLimit = async (
  database: Database,
  actor: Actor,
  targetActorId: string,
  now: number = Date.now()
): Promise<ActionLimitRefusal | null> => {
  const context = await getNewFollowContext(database, actor, targetActorId, now)
  if (!context) return null
  return (
    (await checkFollowing(context)) ??
    (await spend(context, [
      {
        bucket: 'follow',
        noun: 'follow someone',
        windows: context.limits.follows
      }
    ]))
  )
}

const ANCHOR_HREF_REGEX = /<a\b[^>]*?\shref="(https?:[^"]*)"/gi

type PostWords = {
  text: string
  // The content warning. Its links count, because it is all that a copy on
  // Bluesky says; on the fediverse it names nobody.
  summary?: string | null
}

// The links a reader gets, from the text as it is rendered: Markdown has more
// than one way to write an address. The warning is rendered apart, or an open
// code block in it would hide the links of the text. A mention is a link to
// this server's own page of the profile.
const getLinks = (words: PostWords | undefined, domain: string): Set<string> =>
  new Set(
    [words?.text, words?.summary]
      .flatMap((text) =>
        Array.from(
          sanitizeText(convertMarkdownText(domain)(text ?? '')).matchAll(
            ANCHOR_HREF_REGEX
          ),
          ([, href]) => href
        )
      )
      .filter((href) => !href.startsWith(`https://${domain}/@`))
  )

// The Bluesky handles in a post, the ways it can be written there: a reply as
// typed, a copy as plain text or as its warning alone.
const getBlueskyHandles = (words: PostWords | undefined): Set<string> =>
  new Set(
    [words?.text, markdownToBlueskyPlainText(words?.text ?? ''), words?.summary]
      .map((text) => normalizeBlueskyMentions(text ?? ''))
      .flatMap(findBlueskyHandles)
  )

type Handle = { username: string; domain: string | null }

// The handles `getMentions` looks up, by their lowercase text. The pattern also
// finds the `@name` inside an address or a link, which names somebody only when
// this server has a profile by that name; `countStrangers` sees to that. It
// swallows a sentence's full stop with the domain.
const getHandles = (text: string): Map<string, Handle> =>
  new Map(
    Array.from(text.matchAll(MENTION_GLOBAL_REGEX), ({ groups }) => {
      const handle: Handle = {
        username: groups!.username.toLowerCase(),
        domain: groups!.domain?.replace(/\.+$/, '').toLowerCase() || null
      }
      return [`${handle.username}@${handle.domain ?? ''}`, handle]
    })
  )

const without = (values: Set<string>, removed: Set<string>): string[] =>
  [...values].filter((value) => !removed.has(value))

export type PostLimitInput = PostWords & {
  visibility: MastodonVisibility
  // The post this one replies to.
  parent?: Status | null
  // The post before an edit: what it already linked and mentioned was counted
  // when it was posted.
  previous?: PostWords & {
    visibility: MastodonVisibility
    mentionedActorIds: string[]
  }
}

// How many of the people the post newly mentions, or a direct post reaches, do
// not follow the author, counted up to one past `max`. A handle on another
// server this one has never seen cannot be following. The author of the post
// being replied to is part of the conversation rather than a mention; in a
// direct post that holds only when they addressed this author first, or a reply
// would be a way to message any stranger. An edit that turns a post direct
// sends it to everyone it mentioned before, besides those its text names now.
const countStrangers = async (
  { database, actor }: LimitContext,
  input: PostLimitInput,
  max: number
): Promise<number> => {
  const { text, visibility, parent, previous } = input
  const direct = visibility === 'direct'
  const turnsDirect =
    direct && previous !== undefined && previous.visibility !== 'direct'
  const inConversation =
    parent && (!direct || [...parent.to, ...parent.cc].includes(actor.id))
      ? parent.actorId
      : null
  const strangers = new Set<string>()
  const isDone = () => strangers.size > max
  const addUnlessFollowing = async (actorId: string) => {
    if (actorId === actor.id || actorId === inConversation) return
    const follows = await database.isCurrentActorFollowing({
      currentActorId: actorId,
      followingActorId: actor.id
    })
    if (!follows) strangers.add(actorId)
  }

  const mentioned = turnsDirect ? [...previous.mentionedActorIds] : []
  for (const actorId of mentioned) {
    if (isDone()) return strangers.size
    await addUnlessFollowing(actorId)
  }

  const counted = getHandles(turnsDirect ? '' : (previous?.text ?? ''))
  for (const [key, { username, domain }] of getHandles(text)) {
    if (isDone()) return strangers.size
    if (counted.has(key)) continue
    const target = await database.getActorFromUsername({
      username,
      domain: domain ?? actor.domain
    })
    if (target) {
      mentioned.push(target.id)
      await addUnlessFollowing(target.id)
    } else if (domain && domain !== actor.domain) {
      strangers.add(key)
    }
  }

  // What goes to the author's linked Bluesky account mentions the Bluesky
  // handles in it. A public post is copied there, and a reply or quote of a
  // Bluesky post may say unlisted.
  const reachesBluesky = (post: Pick<PostLimitInput, 'visibility'>) =>
    post.visibility === 'public' || post.visibility === 'unlisted'
  const blueskyHandles = reachesBluesky(input)
    ? without(
        getBlueskyHandles(input),
        getBlueskyHandles(
          previous && reachesBluesky(previous) ? previous : undefined
        )
      )
    : []
  if (
    blueskyHandles.length > 0 &&
    (await database.getBlueskyAccount({ actorId: actor.id }))
  ) {
    for (const handle of blueskyHandles) {
      if (isDone()) return strangers.size
      const target = await database.getActorFromUsername({
        username: handle,
        domain: BLUESKY_DOMAIN
      })
      if (target) await addUnlessFollowing(target.id)
      else strangers.add(`${handle}@${BLUESKY_DOMAIN}`)
    }
  }

  if (
    direct &&
    (turnsDirect || !previous) &&
    parent &&
    getStatusVisibility(parent) === 'direct'
  ) {
    for (const recipient of getDirectThreadRecipients(
      actor,
      mentioned,
      parent
    )) {
      if (isDone()) return strangers.size
      await addUnlessFollowing(recipient)
    }
  }
  return strangers.size
}

/** A new post, poll or scheduled post, or an edit of one (`previous`). */
export const checkPostLimits = async (
  database: Database,
  actor: Actor,
  // Read only for an account on a plan.
  getInput: () => Promise<PostLimitInput>,
  now: number = Date.now()
): Promise<ActionLimitRefusal | null> => {
  const context = await getLimitContext(database, actor, now)
  if (!context) return null
  const input = await getInput()
  const { strangerMentions, strangerDirects, links, posts } = context.limits

  // What can never be posted as it is, before anything is counted.
  const linkCount = links
    ? without(
        getLinks(input, actor.domain),
        getLinks(input.previous, actor.domain)
      ).length
    : 0
  if (links && linkCount > links.perPost) {
    return {
      error: `New accounts can put up to ${links.perPost} ${links.perPost === 1 ? 'link' : 'links'} in a post.`,
      retry: null
    }
  }
  const strangers = await countStrangers(
    context,
    input,
    strangerMentions.perPost
  )
  if (strangers > strangerMentions.perPost) {
    return {
      error: `You can mention up to ${strangerMentions.perPost} people who don't follow you in a post.`,
      retry: null
    }
  }
  const direct = input.visibility === 'direct'
  const directsFrom = context.accountCreatedAt + strangerDirects.afterMs
  if (direct && strangers > 0 && now < directsFrom) {
    return {
      error:
        "New accounts can't message people who don't follow them on their first day.",
      retry: {
        afterSeconds: Math.ceil((directsFrom - now) / 1000),
        limit: 0,
        resetAt: Math.ceil(directsFrom / 1000)
      }
    }
  }

  const spendings: Spending[] = [
    { bucket: 'post', noun: 'post', windows: posts }
  ]
  if (strangers > 0) {
    spendings.push(
      direct
        ? {
            bucket: 'direct',
            noun: "message people who don't follow you",
            windows: strangerDirects.windows
          }
        : {
            bucket: 'mention',
            noun: "mention people who don't follow you",
            windows: strangerMentions.windows,
            cost: strangers
          }
    )
  }
  if (links && linkCount > 0) {
    spendings.push({
      bucket: 'link',
      noun: 'post links',
      windows: links.windows,
      cost: linkCount
    })
  }
  return spend(context, spendings)
}

/**
 * The answer to a refused action: 429 with `Retry-After` and Mastodon's
 * `X-RateLimit-*` headers when waiting helps, else 422.
 */
export const actionLimitResponse = (
  req: NextRequest,
  allowedMethods: HttpMethod[],
  { error, retry }: ActionLimitRefusal
) =>
  apiResponse({
    req,
    allowedMethods,
    data: { error },
    responseStatusCode: retry ? 429 : 422,
    additionalHeaders: retry
      ? [
          ['Retry-After', String(retry.afterSeconds)],
          ['X-RateLimit-Limit', String(retry.limit)],
          ['X-RateLimit-Remaining', '0'],
          ['X-RateLimit-Reset', new Date(retry.resetAt * 1000).toISOString()]
        ]
      : []
  })
