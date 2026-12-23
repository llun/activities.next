/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { AdminDomainDetail } from '@/lib/services/domains/adminDomainTypes'

import { DomainBareHandleBox } from './DomainBareHandleBox'

const mockSave = vi.fn()

vi.mock('@/lib/client', () => ({
  updateAdminDomainBareHandle: (...args: unknown[]) => mockSave(...args)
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

describe('DomainBareHandleBox', () => {
  beforeEach(() => {
    mockSave.mockReset()
  })

  it('saves a named holder and shows what the server stored', async () => {
    const onSaved = vi.fn()
    mockSave.mockResolvedValue({
      ...RUN,
      blueskyBareHandleHolder: 'ana@club.example'
    })
    render(<DomainBareHandleBox domain={RUN} onSaved={onSaved} />)

    fireEvent.change(screen.getByLabelText('Holder'), {
      target: { value: ' @Ana@Club.Example ' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('run.example', '@Ana@Club.Example')
    )
    await waitFor(() =>
      expect(screen.getByLabelText('Holder')).toHaveValue('ana@club.example')
    )
    expect(onSaved).toHaveBeenCalled()
  })

  it('clears the holder with null when the field is emptied', async () => {
    mockSave.mockResolvedValue(RUN)
    render(
      <DomainBareHandleBox
        domain={{ ...RUN, blueskyBareHandleHolder: 'ana@club.example' }}
        onSaved={vi.fn()}
      />
    )

    fireEvent.change(screen.getByLabelText('Holder'), {
      target: { value: '' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('run.example', null)
    )
  })
})
