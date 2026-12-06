/** @vitest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  getHostedBlueskyOAuthApps,
  signOutHostedBlueskyOAuthApp
} from '@/lib/client'
import type { HostedBlueskyOAuthApp } from '@/lib/utils/blueskyHosted'

import { HostedBlueskySignedInApps } from './HostedBlueskySignedInApps'

vi.mock('@/lib/client', () => ({
  getHostedBlueskyOAuthApps: vi.fn(),
  signOutHostedBlueskyOAuthApp: vi.fn()
}))

const skeet: HostedBlueskyOAuthApp = {
  clientId: 'https://skeet.example/client-metadata.json',
  name: 'Skeet',
  host: 'skeet.example',
  allowedAt: Date.UTC(2026, 10, 1)
}
const other: HostedBlueskyOAuthApp = {
  clientId: 'https://other.example/client-metadata.json',
  name: 'Other',
  host: 'other.example',
  allowedAt: Date.UTC(2026, 9, 1)
}

describe('HostedBlueskySignedInApps', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('shows placeholder rows and then the empty note', async () => {
    vi.mocked(getHostedBlueskyOAuthApps).mockResolvedValue([])
    render(<HostedBlueskySignedInApps />)
    expect(screen.getByText('Loading signed-in apps')).toBeInTheDocument()
    expect(
      await screen.findByText('No apps signed in yet.')
    ).toBeInTheDocument()
    expect(screen.queryByText('Loading signed-in apps')).not.toBeInTheDocument()
  })

  it('lists each app with a Sign out button', async () => {
    vi.mocked(getHostedBlueskyOAuthApps).mockResolvedValue([skeet, other])
    render(<HostedBlueskySignedInApps />)
    expect(await screen.findByText('Skeet')).toBeInTheDocument()
    expect(screen.getByText(/skeet\.example/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Sign out of Skeet' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Sign out of Other' })
    ).toBeInTheDocument()
  })

  it('signs the app out, drops its row and says so', async () => {
    vi.mocked(getHostedBlueskyOAuthApps).mockResolvedValue([skeet, other])
    vi.mocked(signOutHostedBlueskyOAuthApp).mockResolvedValue(undefined)
    render(<HostedBlueskySignedInApps />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign out of Skeet' })
    )
    expect(await screen.findByText('Signed out of Skeet.')).toBeInTheDocument()
    expect(signOutHostedBlueskyOAuthApp).toHaveBeenCalledWith(skeet.clientId)
    expect(
      screen.queryByRole('button', { name: 'Sign out of Skeet' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Sign out of Other' })
    ).toBeInTheDocument()
  })

  it('shows a failed sign out and keeps the list', async () => {
    vi.mocked(getHostedBlueskyOAuthApps).mockResolvedValue([skeet])
    vi.mocked(signOutHostedBlueskyOAuthApp).mockRejectedValue(
      new Error('Unable to sign the app out.')
    )
    render(<HostedBlueskySignedInApps />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign out of Skeet' })
    )
    expect(
      await screen.findByText('Unable to sign the app out.')
    ).toBeInTheDocument()
    expect(screen.getByText('Skeet')).toBeInTheDocument()
    expect(screen.queryByText(/Signed out of/)).not.toBeInTheDocument()
  })

  it('shows a failed load as an alert instead of the placeholder rows', async () => {
    vi.mocked(getHostedBlueskyOAuthApps).mockRejectedValue(
      new Error('Unable to load signed-in apps.')
    )
    render(<HostedBlueskySignedInApps />)
    await waitFor(() =>
      expect(
        screen.getByText('Unable to load signed-in apps.')
      ).toBeInTheDocument()
    )
    expect(screen.queryByText('Loading signed-in apps')).not.toBeInTheDocument()
  })
})
