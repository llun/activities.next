/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { AdminDomainDetail } from '@/lib/services/domains/adminDomainTypes'

import { DomainBlueskyHostingBox } from './DomainBlueskyHostingBox'

const mockSave = vi.fn()

vi.mock('@/lib/client', () => ({
  updateAdminDomainHosting: (...args: unknown[]) => mockSave(...args)
}))

const RUN: AdminDomainDetail = {
  domain: 'run.example',
  source: 'database',
  name: null,
  description: null,
  contactEmail: null,
  contactProfile: null,
  emailFromAddress: null,
  termsOfService: null,
  privacyPolicy: null,
  termsOfServiceUpdatedAt: null,
  privacyPolicyUpdatedAt: null,
  disabledFeatures: [],
  status: 'on',
  profiles: 1,
  signupsOpen: true,
  allowedEmails: [],
  allowExistingUsers: true,
  blueskyHostingPolicy: null,
  blueskyHostingAllowEmails: null,
  blueskyHostingAllowActors: null,
  blueskyBareHandleHolder: null,
  blueskyClientSignIn: null,
  signupPlan: null,
  signupDailyLimit: null,
  paidSignUpSetup: null,
  lastCheckedAt: null,
  lastCheck: null
}

const PDS_HOSTNAME = 'pds.run.example'

const renderBox = (
  domain: AdminDomainDetail = RUN,
  serverClientSignIn = false
) =>
  render(
    <DomainBlueskyHostingBox
      domain={domain}
      pdsHostname={PDS_HOSTNAME}
      serverClientSignIn={serverClientSignIn}
      onSaved={vi.fn()}
    />
  )

describe('DomainBlueskyHostingBox', () => {
  beforeEach(() => {
    mockSave.mockReset()
  })

  it('offers the three choices and says the server configuration applies when unset', () => {
    renderBox()

    expect(screen.getByRole('radio', { name: 'Nobody' })).toBeInTheDocument()
    expect(
      screen.getByRole('radio', { name: 'Listed accounts' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('radio', { name: 'Everyone on this domain' })
    ).toBeInTheDocument()
    expect(
      screen.getByText('Not set — using the server configuration.')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('shows the two lists for Listed and saves them', async () => {
    mockSave.mockResolvedValue({
      ...RUN,
      blueskyHostingPolicy: 'listed',
      blueskyHostingAllowEmails: ['alice@run.example'],
      blueskyHostingAllowActors: ['bob@run.example']
    })
    renderBox()

    fireEvent.click(screen.getByRole('radio', { name: 'Listed accounts' }))

    const emails = screen.getByLabelText('Email addresses')
    const actors = screen.getByLabelText('Profiles')
    fireEvent.change(emails, { target: { value: 'alice@run.example' } })
    fireEvent.change(actors, { target: { value: 'bob@run.example' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('run.example', {
        blueskyHostingPolicy: 'listed',
        blueskyHostingAllowEmails: ['alice@run.example'],
        blueskyHostingAllowActors: ['bob@run.example'],
        blueskyClientSignIn: null
      })
    )
  })

  it('clears a saved policy back to the server configuration', async () => {
    mockSave.mockResolvedValue({ ...RUN, blueskyHostingPolicy: null })
    renderBox({ ...RUN, blueskyHostingPolicy: 'everyone' })

    fireEvent.click(
      screen.getByRole('button', { name: 'Use the server configuration' })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('run.example', {
        blueskyHostingPolicy: null,
        blueskyClientSignIn: null
      })
    )
  })

  it('explains the wildcard DNS record and certificate for subdomain handles', () => {
    renderBox()

    expect(screen.getByText(/wildcard DNS record for/)).toBeInTheDocument()
    expect(screen.getByText(`*.${PDS_HOSTNAME}`)).toBeInTheDocument()
    expect(screen.getByText(/certificate that covers it/)).toBeInTheDocument()
  })

  describe('Sign in from Bluesky apps', () => {
    const signInSwitch = () =>
      screen.getByRole('switch', { name: 'Sign in from Bluesky apps' })

    it('shows the server configuration while the domain has no setting', () => {
      renderBox(RUN, true)
      expect(signInSwitch()).toHaveAttribute('aria-checked', 'true')
      expect(
        screen.getByText(
          /Not set — using the server configuration \(\s*on\s*\)/
        )
      ).toBeInTheDocument()
    })

    it('saves the switch on the domain, off by default', async () => {
      mockSave.mockResolvedValue({ ...RUN, blueskyClientSignIn: true })
      renderBox()
      expect(signInSwitch()).toHaveAttribute('aria-checked', 'false')

      fireEvent.click(signInSwitch())
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() =>
        expect(mockSave).toHaveBeenCalledWith('run.example', {
          blueskyHostingPolicy: null,
          blueskyClientSignIn: true
        })
      )
    })

    it('clears a saved switch back to the server configuration', async () => {
      mockSave.mockResolvedValue(RUN)
      renderBox({ ...RUN, blueskyClientSignIn: false })

      fireEvent.click(
        screen.getByRole('button', { name: 'Use the server configuration' })
      )
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() =>
        expect(mockSave).toHaveBeenCalledWith('run.example', {
          blueskyHostingPolicy: null,
          blueskyClientSignIn: null
        })
      )
    })
  })
})
