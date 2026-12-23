// The Bluesky sign-in screen's plain-words list of what an app asks for.
// Client-safe: the page and its tests import it.
import {
  AccountPermission,
  BlobPermission,
  IdentityPermission,
  RepoPermission,
  RpcPermission,
  SpacePermission
} from '@atproto/oauth-scopes'

/** An OAuth `scope` string as its space-separated values. */
export const splitOAuthScopes = (value: string | null | undefined): string[] =>
  (value ?? '').split(' ').filter(Boolean)

/**
 * Whether an approval's `scope` string holds every one of `wanted`, letter for
 * letter: a permission that differs in anything, a space's authority
 * (`authority=self`, a DID, `*`) or action (`read_self`, `read`) included, was
 * not on the screen that was approved and is asked for again, a narrower one
 * too.
 */
export const oauthScopesCover = (
  held: string | null | undefined,
  wanted: string[]
): boolean => {
  const approved = new Set(splitOAuthScopes(held))
  return wanted.every((value) => approved.has(value))
}

// Marks an approval's `scope` string as given under the words below for space
// permissions. No client can ask for it, and nothing but these two functions
// reads it. Change it when those words come to cover more than they said.
const SPACE_WORDING = 'approved-space-wording:services'

const isSpaceScope = (value: string) => value.split(/[:?]/, 1)[0] === 'space'

/**
 * What an approval still stands for: one given when a space permission was
 * described as reaching less than it now does holds none of them, so they are
 * asked for again.
 */
export const currentOAuthApproval = (
  scope: string | null | undefined
): string[] => {
  const held = splitOAuthScopes(scope)
  return held.includes(SPACE_WORDING)
    ? held
    : held.filter((value) => !isSpaceScope(value))
}

/** The approval that `existing` becomes once `granted` was allowed too. */
export const mergeOAuthApproval = (
  existing: string | null | undefined,
  granted: string[]
): string =>
  [
    ...new Set([
      ...currentOAuthApproval(existing),
      ...granted,
      ...(granted.some(isSpaceScope) ? [SPACE_WORDING] : [])
    ])
  ].join(' ')

/** One line of what an app may do in atproto Spaces of one type. */
export interface BlueskyOAuthSpaceLine {
  /** What the app may do, in words, naming the type by its title. */
  text: string
  /**
   * The type's NSID, shown in small muted text under the line, or null when
   * the line already names it (no title) or covers every type.
   */
  nsid: string | null
}

export interface BlueskyOAuthScopeSummary {
  /** What the app will be able to do, one line each. */
  can: string[]
  /** What it will be able to do in Spaces, after `can`. */
  spaces: BlueskyOAuthSpaceLine[]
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

const MANAGE_VERBS = {
  create: 'create',
  update: 'change',
  delete: 'delete'
} as const

const capitalize = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1)

const joinOr = (words: string[]): string =>
  words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`

// One to four lines per space type and authority: the account's own data
// ("Read and change your private Bookmarks data" in its own spaces, "… your
// Bookmarks data in spaces run by alice.example" in another's), other members'
// data where `read` reaches it, the account's own spaces themselves ("Create,
// change or delete your own Bookmarks spaces") and, for an app that may set
// their policy, who gets into them. The type is named by
// its lexicon title with the NSID under it, or by the NSID alone when it has no
// title; the authority by its handle, or its DID.
const spaceLines = (
  permissions: SpacePermission[],
  {
    titles,
    authorities,
    account
  }: {
    titles: Readonly<Record<string, string>>
    authorities: Readonly<Record<string, string>>
    account: string | undefined
  }
): BlueskyOAuthSpaceLine[] => {
  const groups = new Map<
    string,
    {
      spaceType: string
      authority: string
      read: boolean
      readOthers: boolean
      write: boolean
      manage: Set<string>
    }
  >()
  for (const permission of permissions) {
    const { spaceType } = permission
    const authority =
      permission.authority === account ? 'self' : permission.authority
    const key = `${spaceType} ${authority}`
    const entry = groups.get(key) ?? {
      spaceType,
      authority,
      read: false,
      readOthers: false,
      write: false,
      manage: new Set<string>()
    }
    for (const action of permission.action) {
      if (action === 'read' || action === 'read_self') {
        entry.read = true
        // Its own spaces can have members too, now or later.
        if (action === 'read') entry.readOthers = true
      }
      // Writes reach only the collections the permission names.
      else if (permission.hasCollections) entry.write = true
    }
    for (const op of permission.manage ?? []) entry.manage.add(op)
    groups.set(key, entry)
  }
  // The widest reach first, so that no list of narrow lines hides it: any
  // authority's spaces, then another's, then the account's own.
  const reach = ({ authority }: { authority: string }) =>
    authority === '*' ? 0 : authority === 'self' ? 2 : 1
  const widestFirst = [...groups.values()].sort((a, b) => reach(a) - reach(b))
  const lines = widestFirst.flatMap((entry) => {
    const { spaceType, authority } = entry
    const every = spaceType === '*'
    const title = every ? null : (titles[spaceType] ?? null)
    const name = title ?? spaceType
    const nsid = !every && title ? spaceType : null
    const own = authority === 'self'
    const anyone = authority === '*'
    const runBy = `run by ${authorities[authority] ?? authority}`
    const texts: string[] = []
    const verbs = [
      ...(entry.read ? ['read'] : []),
      ...(entry.write ? ['change'] : [])
    ]
    if (verbs.length > 0) {
      const doing = capitalize(joinWords(verbs))
      if (own) {
        texts.push(
          `${doing} ${every ? 'all your private space data' : `your private ${name} data`}`
        )
      } else {
        texts.push(
          `${doing} ${every ? 'all your data' : `your ${name} data`} in ${
            anyone ? 'any space, whoever runs it' : `spaces ${runBy}`
          }`
        )
      }
    }
    if (entry.readOthers) {
      texts.push(
        `Read other members' ${every ? 'data' : `${name} data`} in ${
          own
            ? 'your own spaces'
            : anyone
              ? 'any space you belong to'
              : `spaces ${runBy}`
        }`
      )
    }
    const ops = (['create', 'update', 'delete'] as const).filter((op) =>
      entry.manage.has(op)
    )
    // Only an authority manages its spaces: `*` reaches the account's own, and
    // a named other authority none.
    if (ops.length > 0 && (own || anyone)) {
      const doing = capitalize(joinOr(ops.map((op) => MANAGE_VERBS[op])))
      texts.push(
        `${doing} ${every ? 'any of your own spaces' : `your own ${name} spaces`}`
      )
      if (entry.manage.has('create') || entry.manage.has('update')) {
        texts.push(
          `Choose who else can read and write in ${every ? 'your own spaces' : `your own ${name} spaces`}, even everyone, or leave that choice to another service`
        )
      }
    }
    return texts.map((text): BlueskyOAuthSpaceLine => ({ text, nsid }))
  })
  // Two authorities can come to the same words (`self` and `*` management).
  return [
    ...new Map(
      lines.map((line) => [`${line.text} ${line.nsid ?? ''}`, line])
    ).values()
  ]
}

/**
 * Describes what a granted scope list lets an app do: the transition scopes
 * (`atproto`, `transition:generic`, `transition:chat.bsky`,
 * `transition:email`) and granular permissions (`repo:`, `rpc:`, `blob:`,
 * `account:`, `identity:`, `space:`), with each `include:` already expanded
 * to the permissions it holds. `spaceTitles` names space types by their
 * lexicon titles, `spaceAuthorities` the authorities of spaces (DIDs) by their
 * handles, and `signedInDid` is the DID that signs in, whose spaces are
 * "yours". Account settings never go through OAuth here, so the line on what it
 * can't always names them, and says so when the app asked.
 */
export const describeBlueskyOAuthScopes = (
  scopes: string[],
  {
    spaceTitles = {},
    spaceAuthorities = {},
    signedInDid
  }: {
    spaceTitles?: Readonly<Record<string, string>>
    spaceAuthorities?: Readonly<Record<string, string>>
    signedInDid?: string
  } = {}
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
  const space = scopes.flatMap(
    (value) => SpacePermission.fromString(value) ?? []
  )
  const spaces = spaceLines(space, {
    titles: spaceTitles,
    authorities: spaceAuthorities,
    account: signedInDid
  })
  const granular = repo.length + rpc.length + blob.length + spaces.length > 0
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
  if (can.length === 0 && spaces.length === 0) {
    can.push('Know which Bluesky account is yours')
  }

  const settings = askedForSettings
    ? ' It asked to change account settings, which stay on this website.'
    : ''
  if (generic) {
    const messages = can.includes('Read and send your direct messages')
    return {
      can,
      spaces,
      cannot:
        (messages
          ? "It can't change your email or password, or move or delete your account."
          : "It can't read or send direct messages, change your email or password, or move or delete your account.") +
        settings
    }
  }
  return {
    can,
    spaces,
    cannot:
      (granular
        ? "It can't do anything else, change your email or password, or move or delete your account."
        : "It can't post or change anything, read your timeline or messages, or change your account.") +
      settings
  }
}
