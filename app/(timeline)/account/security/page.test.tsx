import Link from 'next/link'
import type { ReactElement, ReactNode } from 'react'

import { FormRow } from '@/lib/components/surface/FormRow'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { Database } from '@/lib/database/types'
import { resolveAuthServiceName } from '@/lib/services/auth/authServiceName'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  SERVED_DOMAIN_REFRESH_MS,
  refreshServedDomains,
  resetServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { ChangePasswordForm } from './ChangePasswordForm'
import { PasskeyManager } from './PasskeyManager'
import { TwoFactorManager } from './TwoFactorManager'
import Page from './page'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/services/auth/authServiceName', () => ({
  resolveAuthServiceName: vi.fn()
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => path)
}))

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'run.example' }))
}))

const findElement = <P,>(
  node: ReactNode,
  type: unknown
): ReactElement<P> | null => {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement<P>(child, type)
      if (found) return found
    }
    return null
  }
  const element = node as ReactElement<{ children?: ReactNode }>
  if (element.type === type) return element as unknown as ReactElement<P>
  return findElement<P>(element.props?.children, type)
}

const findPasskeyManager = (node: ReactNode) =>
  findElement<{ currentDomain: string; domains: { domain: string }[] }>(
    node,
    PasskeyManager
  )

describe('/account/security', () => {
  beforeEach(() => {
    vi.mocked(getDatabase).mockReturnValue(
      {} as unknown as ReturnType<typeof getDatabase>
    )
    vi.mocked(getServerAuthSession).mockResolvedValue(
      {} as unknown as Awaited<ReturnType<typeof getServerAuthSession>>
    )
    vi.mocked(getActorFromSession).mockResolvedValue({
      id: 'https://run.example/users/ana',
      username: 'ana',
      account: {
        id: 'account-id',
        twoFactorEnabled: false,
        passwordHash: 'hash'
      }
    } as unknown as Awaited<ReturnType<typeof getActorFromSession>>)
    vi.mocked(resolveAuthServiceName).mockReset()
    vi.mocked(resolveAuthServiceName).mockResolvedValue('Activities.next')
  })

  afterEach(() => {
    vi.useRealTimers()
    resetServedDomainsForTests()
  })

  // On a stale snapshot a domain an admin turned on would read as untrusted:
  // the passkey chooser would miss it and "here" would be the primary.
  it('refreshes a stale served-domain snapshot before resolving the current domain', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const getActiveServedDomains = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ domain: 'run.example' }])
    await refreshServedDomains({
      getActiveServedDomains
    } as unknown as Database)
    vi.advanceTimersByTime(SERVED_DOMAIN_REFRESH_MS + 1)

    const manager = findPasskeyManager(await Page())

    expect(manager?.props.currentDomain).toBe('run.example')
    expect(manager?.props.domains.map(({ domain }) => domain)).toContain(
      'run.example'
    )
  })

  // The issuer is the name /api/auth gives this domain's instance, so the
  // authenticator entry matches the domain the code was set up on.
  it('labels the authenticator entry with the current domain name', async () => {
    vi.mocked(resolveAuthServiceName).mockResolvedValue('Run: Club')

    const manager = findElement<{ issuer: string }>(
      await Page(),
      TwoFactorManager
    )

    expect(resolveAuthServiceName).toHaveBeenCalledWith(
      expect.anything(),
      'https://test.llun.dev'
    )
    expect(manager?.props.issuer).toBe('Run Club')
  })

  it('shows the change-password form for an account with a password', async () => {
    const page = await Page()
    expect(findElement(page, ChangePasswordForm)).not.toBeNull()
    expect(
      findElement<{ hasPassword: boolean }>(page, TwoFactorManager)?.props
        .hasPassword
    ).toBe(true)
  })

  it('offers to set a password instead of change fields when there is none', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue({
      id: 'https://run.example/users/ana',
      username: 'ana',
      account: { id: 'account-id', twoFactorEnabled: false, passwordHash: null }
    } as unknown as Awaited<ReturnType<typeof getActorFromSession>>)

    const page = await Page()
    expect(findElement(page, ChangePasswordForm)).toBeNull()
    expect(
      findElement<{ hasPassword: boolean }>(page, TwoFactorManager)?.props
        .hasPassword
    ).toBe(false)
  })

  describe('setting a first password by the emailed link', () => {
    const passwordRow = async () => {
      vi.mocked(getActorFromSession).mockResolvedValue({
        id: 'https://run.example/users/ana',
        username: 'ana',
        account: {
          id: 'account-id',
          twoFactorEnabled: false,
          passwordHash: null
        }
      } as unknown as Awaited<ReturnType<typeof getActorFromSession>>)
      const page = await Page()
      const row = findElement<{
        hint: string
        children: (ids: { describedBy: string }) => ReactNode
      }>(page, FormRow)
      return {
        hint: row?.props.hint ?? '',
        control: row?.props.children({ describedBy: 'hint' }) ?? null
      }
    }

    afterEach(() => {
      vi.mocked(getConfig).mockReturnValue(baseConfig)
    })

    const baseConfig = getConfig()

    it('links to the reset page and says it signs out everywhere', async () => {
      vi.mocked(getConfig).mockReturnValue({
        ...baseConfig,
        email: { type: 'smtp' }
      } as unknown as ReturnType<typeof getConfig>)
      const { hint, control } = await passwordRow()
      expect(findElement<{ href: string }>(control, Link)?.props.href).toBe(
        '/auth/forgot-password'
      )
      expect(hint).toContain('signs you out on every device')
    })

    it('offers no link a server without email could not honour', async () => {
      vi.mocked(getConfig).mockReturnValue({
        ...baseConfig,
        email: undefined
      } as unknown as ReturnType<typeof getConfig>)
      const { hint, control } = await passwordRow()
      expect(findElement(control, Link)).toBeNull()
      expect(hint).toContain('can’t send email')
    })
  })
})
