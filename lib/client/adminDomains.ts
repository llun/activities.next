import type {
  AdminDomain,
  AdminDomainDetail,
  AdminDomainFeaturesPatch,
  AdminDomainHostingPatch,
  AdminDomainIdentityPatch,
  AdminDomainList,
  AdminDomainPaidPlanPatch,
  AdminDomainPoliciesPatch
} from '@/lib/services/domains/adminDomainTypes'

// Admin › Served domains. Every call throws an Error carrying the server's message,
// which the forms show as is.

export class AdminDomainRequestError extends Error {
  readonly code: string | null
  // The domain as it stands after a failed "Turn on" (with the new check).
  readonly domain: AdminDomainDetail | null

  constructor(
    message: string,
    code: string | null,
    domain: AdminDomainDetail | null
  ) {
    super(message)
    this.name = 'AdminDomainRequestError'
    this.code = code
    this.domain = domain
  }
}

const domainPath = (domain: string) =>
  `/api/v1/admin/domains/${encodeURIComponent(domain)}`

const readResponse = async <T>(
  response: Response,
  fallback: string
): Promise<T> => {
  if (response.ok) return (await response.json()) as T
  const body = (await response.json().catch(() => null)) as {
    error?: unknown
    code?: unknown
    domain?: unknown
  } | null
  throw new AdminDomainRequestError(
    typeof body?.error === 'string' ? body.error : fallback,
    typeof body?.code === 'string' ? body.code : null,
    body?.domain && typeof body.domain === 'object'
      ? (body.domain as AdminDomainDetail)
      : null
  )
}

const send = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : null)
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : null)
  })

export const getAdminDomains = async (): Promise<AdminDomainList> =>
  readResponse(
    await send('/api/v1/admin/domains', 'GET'),
    'Failed to load domains'
  )

// Adds a domain, runs the check and saves it as off. The returned domain
// carries the check result.
export const addAdminDomain = async (domain: string): Promise<AdminDomain> =>
  readResponse(
    await send('/api/v1/admin/domains', 'POST', { domain }),
    'Failed to add the domain. Please try again.'
  )

export const checkAdminDomain = async (
  domain: string
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(`${domainPath(domain)}/check`, 'POST'),
    'Failed to check the domain. Please try again.'
  )

export const setAdminDomainStatus = async (
  domain: string,
  status: 'on' | 'off'
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', { status }),
    status === 'on'
      ? 'Failed to turn the domain on. Please try again.'
      : 'Failed to turn the domain off. Please try again.'
  )

export interface AdminDomainRegistrations {
  signupsOpen?: boolean
  allowedEmails?: string[]
  allowExistingUsers?: boolean
}

export const updateAdminDomainRegistrations = async (
  domain: string,
  registrations: AdminDomainRegistrations
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', registrations),
    'Failed to save changes. Please try again.'
  )

// Identity fields: trimmed text, or null for "Same as server".
export const updateAdminDomainIdentity = async (
  domain: string,
  identity: Required<AdminDomainIdentityPatch>
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', identity),
    'Failed to save changes. Please try again.'
  )

// Terms and privacy: Markdown text, or null for "Same as server".
export const updateAdminDomainPolicies = async (
  domain: string,
  policies: Required<AdminDomainPoliciesPatch>
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', policies),
    'Failed to save changes. Please try again.'
  )

// Bluesky hosting: the policy and its 'listed' lists, null for "not set".
export const updateAdminDomainHosting = async (
  domain: string,
  // The lists may be left out: they are only sent under 'listed'.
  hosting: AdminDomainHostingPatch &
    Required<Pick<AdminDomainHostingPatch, 'blueskyHostingPolicy'>>
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', hosting),
    'Failed to save changes. Please try again.'
  )

// The bare-handle holder: an admin's profile as `username@domain`, or null
// for an admin's profile on this domain.
export const updateAdminDomainBareHandle = async (
  domain: string,
  blueskyBareHandleHolder: string | null
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', { blueskyBareHandleHolder }),
    'Failed to save changes. Please try again.'
  )

// The plan people pay for when they sign up on the domain, and who writes to
// them.
export const updateAdminDomainPaidPlan = async (
  domain: string,
  plan: AdminDomainPaidPlanPatch
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', plan),
    'Failed to save changes. Please try again.'
  )

// Features: the whole list of features this domain turns off ([] = none).
export const updateAdminDomainFeatures = async (
  domain: string,
  features: Required<AdminDomainFeaturesPatch>
): Promise<AdminDomainDetail> =>
  readResponse(
    await send(domainPath(domain), 'PATCH', features),
    'Failed to save changes. Please try again.'
  )

export const removeAdminDomain = async (domain: string): Promise<void> => {
  await readResponse<unknown>(
    await send(domainPath(domain), 'DELETE'),
    'Failed to remove the domain. Please try again.'
  )
}
