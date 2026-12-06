import type { ReactElement } from 'react'

import { getDatabase } from '@/lib/database'
import { resolveSessionActor } from '@/lib/services/guards/sessionActor'
import { PdsError } from '@/lib/services/pds/errors'
import { getPdsOAuthConsentRequest } from '@/lib/services/pds/oauth/consent'

import { BlueskySignInCard } from './BlueskySignInCard'
import Page from './page'

vi.mock('@/lib/database', () => ({ getDatabase: vi.fn() }))
vi.mock('@/lib/services/guards/sessionActor', () => ({
  resolveSessionActor: vi.fn()
}))
vi.mock('@/lib/services/pds/oauth/consent', () => ({
  getPdsOAuthConsentRequest: vi.fn()
}))

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'social.example' }))
}))
vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  ensureServedDomainsFresh: vi.fn()
}))
vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: vi.fn(() => 'social.example')
}))

const redirectMock = vi.fn((path: string) => path)
vi.mock('next/navigation', () => ({
  redirect: (path: string) => redirectMock(path)
}))

const actor = { id: 'actor-a' }
const searchParams = {
  request_uri: 'urn:ietf:params:oauth:request_uri:req-1',
  client_id: 'https://skeet.example/client-metadata.json'
}

describe('/oauth/bluesky page', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getDatabase).mockReturnValue({} as never)
    vi.mocked(resolveSessionActor).mockResolvedValue({
      type: 'actor',
      actor
    } as never)
  })

  it('sends a signed-out visitor to sign in and back to the same request', async () => {
    vi.mocked(resolveSessionActor).mockResolvedValue({
      type: 'unauthenticated'
    })
    await Page({ searchParams: Promise.resolve(searchParams) })
    const target = new URL(redirectMock.mock.calls[0][0], 'https://x.example')
    expect(target.pathname).toBe('/auth/signin')
    const back = new URL(
      target.searchParams.get('redirectBack') as string,
      'https://x.example'
    )
    expect(back.pathname).toBe('/oauth/bluesky')
    expect(back.searchParams.get('request_uri')).toBe(searchParams.request_uri)
    expect(back.searchParams.get('client_id')).toBe(searchParams.client_id)
    expect(getPdsOAuthConsentRequest).not.toHaveBeenCalled()
  })

  it('shows an error card for a blocked account', async () => {
    vi.mocked(resolveSessionActor).mockResolvedValue({ type: 'blocked' })
    const element = (await Page({
      searchParams: Promise.resolve(searchParams)
    })) as ReactElement
    expect(element.type).not.toBe(BlueskySignInCard)
    expect(JSON.stringify(element.props)).toContain("can't sign in to apps")
    expect(getPdsOAuthConsentRequest).not.toHaveBeenCalled()
  })

  it('shows the request’s own error and no buttons for a PdsError', async () => {
    vi.mocked(getPdsOAuthConsentRequest).mockRejectedValue(
      new PdsError('That request expired.', 'RequestExpired', 404)
    )
    const element = (await Page({
      searchParams: Promise.resolve(searchParams)
    })) as ReactElement
    expect(element.type).not.toBe(BlueskySignInCard)
    const props = element.props as { description: string; children?: unknown }
    expect(props.description).toContain('That request expired.')
    expect(props.children).toBeUndefined()
  })

  it('lets any other failure through', async () => {
    vi.mocked(getPdsOAuthConsentRequest).mockRejectedValue(new Error('boom'))
    await expect(
      Page({ searchParams: Promise.resolve(searchParams) })
    ).rejects.toThrow('boom')
  })

  it('renders the card with only what it draws, never the app logo', async () => {
    vi.mocked(getPdsOAuthConsentRequest).mockResolvedValue({
      client: {
        name: 'Skeet',
        clientId: searchParams.client_id,
        host: 'skeet.example',
        logoUri: 'https://skeet.example/logo.png',
        clientUri: 'https://skeet.example'
      },
      scopes: ['atproto', 'include:app.example.authBasic'],
      grantedScopes: ['atproto', 'repo:app.example.post?action=create'],
      accounts: [{ did: 'did:plc:alice', handle: 'a.pds', name: 'Alice' }],
      autoApprove: false
    } as never)
    const element = (await Page({
      searchParams: Promise.resolve(searchParams)
    })) as ReactElement
    expect(element.type).toBe(BlueskySignInCard)
    const props = element.props as Record<string, unknown>
    expect(props.requestUri).toBe(searchParams.request_uri)
    // The card describes what allowing grants: permission sets expanded.
    expect(props.view).toEqual({
      client: { name: 'Skeet', host: 'skeet.example' },
      scopes: ['atproto', 'repo:app.example.post?action=create'],
      accounts: [{ did: 'did:plc:alice', handle: 'a.pds', name: 'Alice' }],
      autoApprove: false
    })
    expect(JSON.stringify(props)).not.toContain('logo.png')
    // The request is checked against the domain the page was opened on.
    expect(getPdsOAuthConsentRequest).toHaveBeenCalledWith(
      expect.objectContaining({ servedDomain: 'social.example' })
    )
  })
})
