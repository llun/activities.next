import { parseSync } from '@swc/core'
import fs from 'fs'
import path from 'path'

// A merged profile's server-added "Bluesky" Account field is opt-in
// (`signedIn`, off by default) so a signed-out caller never sees the merge.
// Every route that serves a verified viewer must pass it, or the field comes
// and goes for the same signed-in caller from one route to the next. The
// behaviour is pinned end to end for a few routes in
// blueskyClientContract.test.ts; this table holds the rest to it: every
// Mastodon account read in each file states `signedIn`.

const SIGNED_IN_FILES = [
  'app/api/v1/accounts/[id]/route.ts',
  'app/api/v1/accounts/[id]/followCollectionHandler.ts',
  'app/api/v1/accounts/[id]/endorsements/route.ts',
  'app/api/v1/accounts/lookup/route.ts',
  'app/api/v1/accounts/search/route.ts',
  'app/api/v1/accounts/familiar_followers/route.ts',
  'app/api/v1/blocks/route.ts',
  'app/api/v1/mutes/route.ts',
  'app/api/v1/follow_requests/route.ts',
  'app/api/v1/endorsements/route.ts',
  'app/api/v1/statuses/[id]/favourited_by/route.ts',
  'app/api/v1/statuses/[id]/reblogged_by/route.ts',
  'app/api/v1/reports/route.ts',
  'app/api/v1/preferences/route.ts',
  'app/api/v2/search/route.ts',
  'app/api/v2/notifications/[group_key]/accounts/route.ts',
  'lib/services/mastodon/getMastodonStatus.ts',
  'lib/services/mastodon/getMastodonConversation.ts',
  'lib/services/mastodon/remoteFollowCollection.ts',
  'lib/services/notifications/getMastodonNotification.ts',
  'lib/services/notifications/getNotificationGroupsEnvelope.ts',
  'lib/services/notifications/getMastodonNotificationRequest.ts',
  'lib/services/reactions/getStatusReactionList.ts',
  'lib/services/suggestions/getSuggestionAccounts.ts',
  'lib/services/accounts/credentialsHandler.ts',
  'lib/services/accounts/updateCredentialsHandler.ts',
  'lib/services/accounts/profileHandler.ts',
  'lib/services/accounts/profileImageHandlers.ts',
  'lib/database/domains/list/queries.ts'
]

// The options object is the first argument of the database methods and the
// third of the domain function `getMastodonActors(db, ids, options)`.
const OPTIONS_ARGUMENT: Record<string, number> = {
  getMastodonActorFromId: 0,
  getMastodonActorsFromIds: 0,
  getMastodonActors: 2
}

type Node = Record<string, unknown>

const walk = (node: unknown, visit: (node: Node) => void): void => {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit))
    return
  }
  visit(node as Node)
  Object.values(node as Node).forEach((child) => walk(child, visit))
}

const calleeName = (callee: unknown): string | null => {
  const node = callee as {
    type?: string
    value?: string
    property?: { value?: string }
  }
  if (node?.type === 'Identifier') return node.value ?? null
  if (node?.type === 'MemberExpression') return node.property?.value ?? null
  return null
}

// Whether the argument names `signedIn` anywhere: a key, a shorthand, or a
// conditional spread (`...(viewer ? { signedIn: true } : {})`).
const statesSignedIn = (argument: unknown) =>
  JSON.stringify(argument ?? null).includes('"value":"signedIn"')

const accountReads = (file: string) => {
  const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
  const module = parseSync(source, {
    syntax: 'typescript',
    tsx: file.endsWith('.tsx')
  })
  const reads: { callee: string; signedIn: boolean }[] = []
  walk(module, (node) => {
    if (node.type !== 'CallExpression') return
    const callee = calleeName(node.callee)
    if (!callee || !Object.hasOwn(OPTIONS_ARGUMENT, callee)) return
    const args = (node.arguments ?? []) as { expression?: unknown }[]
    reads.push({
      callee,
      signedIn: statesSignedIn(args[OPTIONS_ARGUMENT[callee]]?.expression)
    })
  })
  return reads
}

describe('the merged Bluesky field on routes that serve a signed-in viewer', () => {
  it.each(SIGNED_IN_FILES)(
    '%s passes signedIn on every account read',
    (file) => {
      const reads = accountReads(file)
      expect(reads.length).toBeGreaterThan(0)
      expect(reads.filter((read) => !read.signedIn)).toEqual([])
    }
  )
})
