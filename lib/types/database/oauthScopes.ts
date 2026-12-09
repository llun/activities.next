// Single source of truth for the scopes the server registers, authorizes, and
// advertises in OAuth/OpenID metadata. Kept free of zod so client components
// like the OAuth consent card can import `UsableScopes` without pulling zod
// or server database type barrels into the browser bundle.
export const UsableScopes = [
  // OpenID Connect
  'openid',
  'profile',
  'email',
  // Read
  'read',
  'read:accounts',
  'read:blocks',
  'read:bookmarks',
  'read:collections',
  'read:conversations',
  'read:favourites',
  'read:filters',
  'read:follows',
  'read:lists',
  'read:mutes',
  'read:notifications',
  'read:search',
  'read:statuses',
  // Write
  'write',
  'write:accounts',
  'write:blocks',
  'write:bookmarks',
  'write:collections',
  'write:conversations',
  'write:favourites',
  'write:filters',
  'write:follows',
  'write:lists',
  'write:media',
  'write:mutes',
  'write:notifications',
  'write:reports',
  'write:statuses',
  // Aggregate / push
  'follow',
  'push',
  // Admin. The aggregate admin scopes plus Mastodon's documented granular admin
  // scopes. These are recognized so admin clients can register and authorize
  // with specific granular scopes. AdminApiGuard accepts the aggregate
  // admin:read / admin:write, or a route's own granular scope when the route
  // opts in with `{ resource }`; the coarse read / write never satisfy it.
  'admin:read',
  'admin:read:accounts',
  'admin:read:reports',
  'admin:read:domain_allows',
  'admin:read:domain_blocks',
  'admin:read:ip_blocks',
  'admin:read:email_domain_blocks',
  'admin:read:canonical_email_blocks',
  'admin:write',
  'admin:write:accounts',
  'admin:write:reports',
  'admin:write:domain_allows',
  'admin:write:domain_blocks',
  'admin:write:ip_blocks',
  'admin:write:email_domain_blocks',
  'admin:write:canonical_email_blocks'
] as const
