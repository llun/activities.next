// The Bluesky sign-in screen's plain-words list of what an app asks for.
// Client-safe: the page and its tests import it.
import {
  AccountPermission,
  BlobPermission,
  IdentityPermission,
  RepoPermission,
  RpcPermission
} from '@atproto/oauth-scopes'

/** An OAuth `scope` string as its space-separated values. */
export const splitOAuthScopes = (value: string | null | undefined): string[] =>
  (value ?? '').split(' ').filter(Boolean)

/** Whether an approval's `scope` string holds every one of `wanted`. */
export const oauthScopesCover = (
  held: string | null | undefined,
  wanted: string[]
): boolean => {
  const approved = new Set(splitOAuthScopes(held))
  return wanted.every((value) => approved.has(value))
}

export interface BlueskyOAuthScopeSummary {
  /** What the app will be able to do, one line each. */
  can: string[]
  /** The one line on what it can't. */
  cannot: string
}

// Bluesky's own record types, by what a person calls them.
const COLLECTION_NAMES: Record<string, string> = {
  'app.bsky.feed.post': 'posts',
  'app.bsky.feed.like': 'likes',
  'app.bsky.feed.repost': 'reposts',
  'app.bsky.graph.follow': 'follows',
  'app.bsky.graph.block': 'blocks',
  'app.bsky.graph.list': 'lists',
  'app.bsky.graph.listitem': 'list members',
  'app.bsky.graph.listblock': 'blocked lists',
  'app.bsky.graph.starterpack': 'starter packs',
  'app.bsky.graph.verification': 'verifications',
  'app.bsky.actor.profile': 'profile',
  'app.bsky.actor.status': 'status',
  'app.bsky.feed.threadgate': 'reply settings',
  'app.bsky.feed.postgate': 'quote settings',
  'app.bsky.feed.generator': 'feeds',
  'app.bsky.labeler.service': 'labeler',
  'app.bsky.notification.declaration': 'notification settings',
  'chat.bsky.actor.declaration': 'message settings'
}

const VERBS = { create: 'create', update: 'change', delete: 'delete' } as const

const joinWords = (words: string[]): string =>
  words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`

const MAX_NAMED = 6

// "a, b and 3 more": a long list stays one line.
const nameSome = (names: string[]): string =>
  names.length > MAX_NAMED
    ? `${names.slice(0, MAX_NAMED).join(', ')} and ${names.length - MAX_NAMED} more`
    : joinWords(names)

// One line per set of actions: "Create and delete your posts and likes".
const repoLines = (permissions: RepoPermission[]): string[] => {
  const byActions = new Map<string, Set<string>>()
  for (const permission of permissions) {
    const key = (['create', 'update', 'delete'] as const)
      .filter((action) => permission.action.includes(action))
      .map((action) => VERBS[action])
      .join(',')
    const collections = byActions.get(key) ?? new Set<string>()
    for (const collection of permission.collection) collections.add(collection)
    byActions.set(key, collections)
  }
  return [...byActions].map(([key, collections]) => {
    const verbs = joinWords(key.split(','))
    const doing = verbs.charAt(0).toUpperCase() + verbs.slice(1)
    if (collections.has('*')) return `${doing} all your Bluesky records`
    const all = [...collections]
    const known = all.flatMap(
      (collection) => COLLECTION_NAMES[collection] ?? []
    )
    const other = all.filter((collection) => !COLLECTION_NAMES[collection])
    const parts = [
      // Every kind Bluesky names is listed: the app picks the order, so a cut
      // list could hide the ones that matter.
      ...(known.length > 0 ? [`your ${joinWords(known)}`] : []),
      ...(other.length > 0 ? [`records of type ${nameSome(other)}`] : [])
    ]
    return `${doing} ${parts.join(', and ')}`
  })
}

// A method's name in words, so the screen shows no API names: "getTimeline"
// reads "get timeline".
const methodWords = (method: string): string =>
  method.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()

const rpcLines = (permissions: RpcPermission[]): string[] => {
  const lines: string[] = []
  const methods = new Set<string>()
  let chat = false
  for (const permission of permissions) {
    for (const lxm of permission.lxm) {
      // Any method can be a chat one, so `*` says messages too.
      if (lxm === '*') {
        lines.push('Use Bluesky services as you')
        chat = true
      } else if (lxm.toLowerCase().startsWith('chat.bsky.')) chat = true
      else methods.add(methodWords(lxm.slice(lxm.lastIndexOf('.') + 1)))
    }
  }
  if (methods.size > 0) {
    lines.push(`Use Bluesky features as you: ${nameSome([...methods])}`)
  }
  if (chat) lines.push('Read and send your direct messages')
  return lines
}

const blobLines = (permissions: BlobPermission[]): string[] => {
  const accept = new Set(permissions.flatMap((p) => [...p.accept]))
  if (accept.has('*/*')) return ['Upload files of any kind']
  const lines: string[] = []
  if (accept.has('image/*')) lines.push('Upload images')
  if (accept.has('video/*')) lines.push('Upload video')
  const other = [...accept].filter(
    (type) => type !== 'image/*' && type !== 'video/*'
  )
  if (other.length > 0) lines.push(`Upload files of type ${nameSome(other)}`)
  return lines
}

/**
 * Describes what a granted scope list lets an app do: the transition scopes
 * (`atproto`, `transition:generic`, `transition:chat.bsky`,
 * `transition:email`) and granular permissions (`repo:`, `rpc:`, `blob:`,
 * `account:`, `identity:`), with each `include:` already expanded to the
 * permissions it holds. Account settings never go through OAuth here, so the
 * line on what it can't always names them, and says so when the app asked.
 */
export const describeBlueskyOAuthScopes = (
  scopes: string[]
): BlueskyOAuthScopeSummary => {
  const generic = scopes.includes('transition:generic')
  // Chat only works on top of generic access (the server checks both).
  const transitionChat = generic && scopes.includes('transition:chat.bsky')
  const repo = scopes.flatMap((value) => RepoPermission.fromString(value) ?? [])
  const rpc = scopes.flatMap((value) => RpcPermission.fromString(value) ?? [])
  const blob = scopes.flatMap((value) => BlobPermission.fromString(value) ?? [])
  const account = scopes.flatMap(
    (value) => AccountPermission.fromString(value) ?? []
  )
  const identity = scopes.flatMap(
    (value) => IdentityPermission.fromString(value) ?? []
  )
  const granular = repo.length + rpc.length + blob.length > 0
  const email =
    scopes.includes('transition:email') ||
    // `manage` holds `read`: either one lets the app see the address.
    account.some((permission) => permission.attr === 'email')
  const askedForSettings =
    identity.length > 0 ||
    // Reading the account's status or repo changes nothing.
    account.some((permission) => permission.action.includes('manage'))

  const can = generic
    ? [
        'Post, reply, like, repost and follow as you',
        'Change your profile, lists, blocks and other Bluesky records',
        'Upload images and video',
        'Read your timeline, notifications and Bluesky settings'
      ]
    : [...repoLines(repo), ...blobLines(blob)]
  const rpcCan = generic
    ? rpcLines(rpc).filter(
        (line) => line === 'Read and send your direct messages'
      )
    : rpcLines(rpc)
  for (const line of [
    ...rpcCan,
    ...(transitionChat ? ['Read and send your direct messages'] : [])
  ]) {
    if (!can.includes(line)) can.push(line)
  }
  if (email) can.push('See your email address')
  if (can.length === 0) can.push('Know which Bluesky account is yours')

  const settings = askedForSettings
    ? ' It asked to change account settings, which stay on this website.'
    : ''
  if (generic) {
    const messages = can.includes('Read and send your direct messages')
    return {
      can,
      cannot:
        (messages
          ? "It can't change your email or password, or move or delete your account."
          : "It can't read or send direct messages, change your email or password, or move or delete your account.") +
        settings
    }
  }
  return {
    can,
    cannot:
      (granular
        ? "It can't do anything else, change your email or password, or move or delete your account."
        : "It can't post or change anything, read your timeline or messages, or change your account.") +
      settings
  }
}
