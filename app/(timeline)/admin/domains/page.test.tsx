/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import type { AdminDomain } from '@/lib/services/domains/adminDomainTypes'

import Page from './page'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({}))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn().mockResolvedValue({
    user: { email: 'admin@social.example' }
  })
}))

vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: vi.fn().mockResolvedValue({ id: 'admin' })
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`Unexpected redirect to ${path}`)
  })
}))

const domain = (name: string, source: AdminDomain['source']): AdminDomain => ({
  domain: name,
  source,
  name: null,
  status: 'on',
  profiles: 0,
  signupsOpen: false,
  allowedEmails: [],
  allowExistingUsers: false,
  lastCheckedAt: null,
  lastCheck: null
})

const mockGetAdminDomainList = vi.fn()
vi.mock('@/lib/services/domains/adminDomains', () => ({
  getAdminDomainList: (...args: unknown[]) => mockGetAdminDomainList(...args)
}))

describe('Admin › Served domains', () => {
  beforeEach(() => {
    mockGetAdminDomainList.mockResolvedValue({
      domains: [
        domain('social.example', 'primary'),
        domain('trusted.example', 'env'),
        domain('added.example', 'database')
      ],
      wildcards: []
    })
  })

  // The primary's own page is the only place its Bluesky hosting and
  // bare-handle settings can be changed, so its row links there too.
  it('links every domain, the primary included, to its own settings page', async () => {
    render(await Page())

    for (const name of ['social.example', 'trusted.example', 'added.example']) {
      const link = screen.getByRole('link', { name: `Edit ${name}` })
      expect(link).toHaveAttribute('href', `/admin/domains/${name}`)
    }
    const primaryRow = screen
      .getByRole('link', { name: 'Edit social.example' })
      .closest('tr')
    expect(primaryRow).not.toBeNull()
    expect(
      within(primaryRow as HTMLElement).queryByRole('link', {
        name: /Server settings/
      })
    ).toBeNull()
  })
})
