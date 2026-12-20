// Client-safe shape of an actor's linked Bluesky account, as Settings › Other
// networks shows it. Built by lib/services/bluesky/account.ts.

export const BLUESKY_APP_PASSWORD_PATTERN = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i

export interface BlueskyLinkedAccount {
  did: string
  handle: string
  pdsUrl: string
  // hosted: on this server's PDS, managed under "Host my Bluesky account here".
  authType: 'oauth' | 'app_password' | 'hosted'
  domainHandle: boolean
  // False once the PDS refused the stored session: link again to fix it.
  // Always true for a hosted account, which has no session.
  sessionActive: boolean
  // An OAuth link whose grant is full access (`transition:generic`): made
  // before this server asked only for what it uses, or on a server without
  // the narrower scopes. Signing in again narrows it where the server can.
  fullAccess: boolean
  // A narrow OAuth link made before this server asked to block, mute, report
  // and set who may quote a copy on Bluesky: those stay here until the user
  // signs in again. False for full access, an app password or a hosted one.
  missingModeration: boolean
  // Blocks, mutes and reports of Bluesky accounts also reach Bluesky: true
  // for a hosted account, an app password and an OAuth grant holding their
  // scopes (the dialogs ask any other link to sign in again).
  moderationAllowed: boolean
  // ISO time of the last Home sync that finished; null before the first.
  lastSyncedAt: string | null
  // Home has not been opened here for a while, so its Bluesky Home timeline
  // is not synced until it is (lib/services/bluesky/homeOpened.ts).
  homePaused: boolean
  // Why the latest Home sync failed; null once one succeeds.
  syncError: string | null
  // Whether a new public post is cross-posted to Bluesky by default.
  crosspostByDefault: boolean
}

export interface BlueskyAccountState {
  // Bluesky sign-in (OAuth) is configured on this server.
  oauthAvailable: boolean
  account: BlueskyLinkedAccount | null
  // Set for an admin: the served domain this profile lives on, which it may
  // answer /.well-known/atproto-did for, and who holds it now.
  instanceHandle: {
    host: string
    // inactive: this profile's own claim, which counts for nothing now (it
    // is no longer an admin, or lives on another domain); it can be let go.
    // hosted: this profile's own claim, which a Bluesky account hosted on this
    // server overrides; it can be let go.
    status: 'yours' | 'free' | 'taken' | 'inactive' | 'hosted'
  } | null
}

export interface BlueskyHandleCheck {
  handle: string
  // The handle and the DID point at each other (DNS or HTTPS).
  verified: boolean
  // `_atproto.<handle>` holds `did=<did>`; null when DNS could not answer.
  dnsRecord: boolean | null
}

// The TXT record a domain handle needs.
export const getBlueskyDnsRecord = (handle: string, did: string) => ({
  name: `_atproto.${handle}`,
  value: `did=${did}`
})
