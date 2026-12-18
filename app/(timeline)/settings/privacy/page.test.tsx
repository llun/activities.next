/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, render, screen, within } from '@testing-library/react'

import { getVisitedFeatures } from '@/lib/services/domains/visitedFeatures'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { getActorProfile } from '@/lib/types/domain/actor'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'

const mockDatabase = {}

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => mockDatabase)
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn().mockResolvedValue({
    user: { email: 'anna@llun.test' }
  })
}))

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: vi.fn().mockResolvedValue({
    features: { fitness: true }
  })
}))

vi.mock('@/lib/services/domains/visitedFeatures', () => ({
  getVisitedFeatures: vi.fn()
}))

const ACTOR = {
  id: 'https://llun.test/users/anna',
  username: 'anna',
  domain: 'llun.test',
  name: 'Anna',
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  inboxUrl: 'https://llun.test/users/anna/inbox',
  sharedInboxUrl: 'https://llun.test/inbox',
  followersUrl: 'https://llun.test/users/anna/followers',
  publicKey: 'public-key',
  account: { id: 'acct-1', defaultActorId: null }
}

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/types/domain/actor', () => ({
  getActorProfile: vi.fn(() => ({
    username: 'anna',
    domain: 'llun.test',
    name: 'Anna',
    summary: '',
    manuallyApprovesFollowers: true
  }))
}))

const redirect = vi.fn((path: string) => {
  throw new Error(`redirect:${path}`)
})

vi.mock('next/navigation', () => ({
  redirect: (path: string) => redirect(path)
}))

describe('/settings/privacy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActorFromSession).mockResolvedValue(ACTOR as never)
    vi.mocked(getResolvedServerSettings).mockResolvedValue({
      features: { fitness: true }
    } as never)
    const defaultFeatures = {
      fitness: true,
      explore: false,
      messages: false
    }
    vi.mocked(getVisitedFeatures).mockImplementation(async (features) => ({
      ...defaultFeatures,
      ...features
    }))
    vi.mocked(getActorProfile).mockReturnValue({
      username: 'anna',
      domain: 'llun.test',
      name: 'Anna',
      summary: '',
      manuallyApprovesFollowers: true
    } as never)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders Followers group and Manually approve followers switch', async () => {
    render(await Page())

    const group = screen.getByRole('group', { name: 'Followers' })
    expect(group).toHaveTextContent('Control who can follow you.')
    expect(
      within(group).getByText('When on, you approve each follow request.')
    ).toBeInTheDocument()
    const switchElement = within(group).getByLabelText(
      'Manually approve followers'
    )
    expect(switchElement).toBeInTheDocument()
    expect(switchElement).toBeChecked()
  })

  it('renders switch as unchecked when manuallyApprovesFollowers is false', async () => {
    vi.mocked(getActorProfile).mockReturnValueOnce({
      username: 'anna',
      domain: 'llun.test',
      name: 'Anna',
      summary: '',
      manuallyApprovesFollowers: false
    } as never)
    render(await Page())

    const switchElement = screen.getByLabelText('Manually approve followers')
    expect(switchElement).toBeInTheDocument()
    expect(switchElement).not.toBeChecked()
  })

  it('has hidden returnTo="/settings/privacy" and marker, no postLineLimit field', async () => {
    render(await Page())

    const switchInput = screen.getByLabelText('Manually approve followers')
    const form = switchInput.closest('form') as HTMLFormElement
    expect(form).toHaveAttribute('action', '/api/v1/accounts/profile')
    const formData = new FormData(form)
    expect(formData.get('returnTo')).toBe('/settings/privacy')
    expect(formData.get('manuallyApprovesFollowers_marker')).toBe('true')
    expect(formData.get('indexable_marker')).toBe('true')
    expect(formData.get('postLineLimit')).toBeNull()
  })

  it('renders Search group and Include my public posts in search results switch unchecked by default', async () => {
    render(await Page())

    const group = screen.getByRole('group', { name: 'Search' })
    expect(group).toHaveTextContent(
      'Whether your posts can be found by the words in them.'
    )
    const switchElement = within(group).getByLabelText(
      'Include my public posts in search results'
    )
    expect(switchElement).toBeInTheDocument()
    expect(switchElement).not.toBeChecked()
    expect(switchElement).toHaveAttribute('id', 'indexableInput')
    const form = switchElement.closest('form') as HTMLFormElement
    expect(new FormData(form).get('indexable_marker')).toBe('true')
  })

  it('renders search indexable switch as checked when actor.indexable is true', async () => {
    vi.mocked(getActorFromSession).mockResolvedValueOnce({
      ...ACTOR,
      indexable: true
    } as never)
    render(await Page())

    const switchElement = screen.getByLabelText(
      'Include my public posts in search results'
    )
    expect(switchElement).toBeChecked()
  })

  it('renders the Discovery switch on by default, with its marker', async () => {
    render(await Page())

    const group = screen.getByRole('group', { name: 'Discovery' })
    const switchElement = within(group).getByLabelText(
      'Suggest my profile in discovery'
    )
    expect(switchElement).toBeChecked()
    expect(switchElement).toHaveAttribute('id', 'discoverableInput')
    const form = switchElement.closest('form') as HTMLFormElement
    expect(new FormData(form).get('discoverable_marker')).toBe('true')
  })

  it('renders the Discovery switch off when the profile opted out', async () => {
    vi.mocked(getActorFromSession).mockResolvedValueOnce({
      ...ACTOR,
      discoverable: false
    } as never)
    render(await Page())

    expect(
      screen.getByLabelText('Suggest my profile in discovery')
    ).not.toBeChecked()
  })

  it('links to Fitness and Gallery privacy', async () => {
    render(await Page())

    expect(
      screen.getByText('Set in Fitness and Gallery, where the places are.')
    ).toBeInTheDocument()

    const fitnessLink = screen.getByRole('link', { name: /Fitness privacy/ })
    expect(fitnessLink).toHaveAttribute('href', '/fitness/privacy')

    const galleryLink = screen.getByRole('link', { name: /Gallery privacy/ })
    expect(galleryLink).toHaveAttribute('href', '/gallery/privacy')
  })

  it('hides Fitness privacy when fitness is disabled, while still showing Gallery privacy', async () => {
    vi.mocked(getVisitedFeatures).mockResolvedValueOnce({
      fitness: false,
      explore: false,
      messages: false
    })
    render(await Page())

    expect(
      screen.getByText('Set in Gallery, where the places are.')
    ).toBeInTheDocument()

    expect(
      screen.queryByRole('link', { name: /Fitness privacy/ })
    ).not.toBeInTheDocument()

    const galleryLink = screen.getByRole('link', { name: /Gallery privacy/ })
    expect(galleryLink).toBeInTheDocument()
    expect(galleryLink).toHaveAttribute('href', '/gallery/privacy')
  })

  it('redirects to /auth/signin if unauthenticated', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null as never)

    await expect(Page()).rejects.toThrow('redirect:/auth/signin')
  })
})
