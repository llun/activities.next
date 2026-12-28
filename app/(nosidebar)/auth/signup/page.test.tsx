/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import type { DomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'

import Page from './page'

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://canonical.example'
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => ({}))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn()
}))

vi.mock('@/lib/services/billing/stripe/prices', () => ({
  getPlanPrices: vi.fn()
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn()
}))

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  },
  useRouter: () => ({ push: vi.fn() })
}))

const policy = { markdown: 'x', updatedAt: null, source: 'server' } as const

const renderPage = async (
  overrides: Partial<DomainIdentity> = {},
  redirectBack?: string
) => {
  vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
    domain: 'run.example',
    source: 'primary',
    name: 'Run Club',
    shortName: '',
    description: '',
    contactEmail: '',
    emailFromAddress: null,
    isPaid: false,
    termsOfService: null,
    privacyPolicy: null,
    disabledFeatures: [],
    ...overrides
  })
  render(await Page({ searchParams: Promise.resolve({ redirectBack }) }))
}

describe('sign-up page', () => {
  beforeEach(() => {
    // The radio buttons measure themselves.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    vi.mocked(getVisitedSignUpDomain).mockResolvedValue({
      open: true,
      domain: 'run.example',
      displayName: 'Run Club'
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('has no agreement checkbox when the domain has neither document', async () => {
    await renderPage()

    expect(screen.getByLabelText('Email')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('requires agreeing to both documents, linked in new tabs', async () => {
    await renderPage({ termsOfService: policy, privacyPolicy: policy })

    const checkbox = screen.getByRole('checkbox', {
      name: 'I agree to the terms of service and privacy policy of Run Club.'
    })
    expect(checkbox).toBeRequired()
    expect(checkbox).toHaveAttribute('name', 'agreement')
    expect(checkbox).toHaveAttribute('value', 'true')

    const terms = screen.getByRole('link', { name: 'terms of service' })
    expect(terms).toHaveAttribute('href', '/terms-of-service')
    expect(terms).toHaveAttribute('target', '_blank')
    expect(terms).toHaveAttribute('rel', expect.stringContaining('noopener'))
    const privacy = screen.getByRole('link', { name: 'privacy policy' })
    expect(privacy).toHaveAttribute('href', '/privacy-policy')
    expect(privacy).toHaveAttribute('target', '_blank')
  })

  it('names only the terms when only they are set', async () => {
    await renderPage({ termsOfService: policy })

    expect(
      screen.getByRole('checkbox', {
        name: 'I agree to the terms of service of Run Club.'
      })
    ).toBeRequired()
    expect(screen.queryByRole('link', { name: 'privacy policy' })).toBeNull()
  })

  it('names only the privacy policy when only it is set', async () => {
    await renderPage({ privacyPolicy: policy })

    expect(
      screen.getByRole('checkbox', {
        name: 'I agree to the privacy policy of Run Club.'
      })
    ).toBeRequired()
    expect(screen.queryByRole('link', { name: 'terms of service' })).toBeNull()
  })

  it('says nothing of paying on a domain that sells no plan', async () => {
    await renderPage()

    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText(/You pay/)).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
    expect(getPlanPrices).not.toHaveBeenCalled()
  })

  it('asks how to pay on a domain that sells a plan', async () => {
    vi.mocked(getVisitedSignUpDomain).mockResolvedValue({
      open: true,
      full: false,
      plan: 'shared',
      domain: 'paid.example',
      displayName: 'Paid'
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
    vi.mocked(getPlanPrices).mockResolvedValue({
      month: { amount: 300, currency: 'USD' },
      year: { amount: 3600, currency: 'USD' }
    })
    vi.stubEnv('ACTIVITIES_BILLING_SHARED_STORAGE_BYTES', String(5 * 1024 ** 3))
    await renderPage()
    expect(
      within(screen.getByRole('list', { name: 'What your plan includes' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Photos and videos up to 5 GB',
      'Public posts are checked before they go out',
      'Cancel any time'
    ])

    expect(getPlanPrices).toHaveBeenCalledWith('shared')
    expect(screen.getByRole('radio', { name: /\$36 a year/ })).toBeChecked()
  })

  it('has no form while nobody could pay for the plan', async () => {
    vi.mocked(getVisitedSignUpDomain).mockResolvedValue({
      open: true,
      full: false,
      plan: 'shared',
      domain: 'paid.example',
      displayName: 'Paid'
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
    vi.mocked(getPlanPrices).mockResolvedValue(null)
    await expect(renderPage()).rejects.toThrow('REDIRECT:/')
  })

  it('says to come back when the domain took all it may today', async () => {
    vi.mocked(getVisitedSignUpDomain).mockResolvedValue({
      open: false,
      full: true,
      plan: 'shared',
      domain: 'paid.example',
      displayName: 'Paid'
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
    await renderPage()

    expect(
      screen.getByRole('heading', { name: 'Sign-ups are full for today' })
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Email')).toBeNull()
    expect(
      screen.getByRole('link', { name: 'Back to sign in' })
    ).toHaveAttribute('href', '/auth/signin')
  })

  it('sends the shared post it was opened from with the form', async () => {
    await renderPage(
      {},
      '/@ada@run.example/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )

    expect(
      document.querySelector('form input[type="hidden"][name="redirectBack"]')
    ).toHaveValue('/@ada@run.example/0198c1f2-7a3b-7c4d-8e5f-0123456789ab')
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin?redirectBack=%2F%40ada%40run.example%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
  })

  it.each([undefined, '//evil.example', '/auth/signup', '/api/v1/instance'])(
    'comes back nowhere in particular for %j',
    async (redirectBack) => {
      await renderPage({}, redirectBack)

      expect(document.querySelector('[name="redirectBack"]')).toBeNull()
      expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
        'href',
        '/auth/signin'
      )
    }
  )

  it('sends a signed-in visitor on through the sign-in page', async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: 'ana@example.com' }
    } as Awaited<ReturnType<typeof getServerAuthSession>>)

    await expect(
      renderPage({}, '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab')
    ).rejects.toThrow(
      'REDIRECT:/auth/signin?redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    )
    await expect(renderPage()).rejects.toThrow(/REDIRECT:\/$/)
  })

  it('leads to the start page when sign-ups are closed', async () => {
    vi.mocked(getVisitedSignUpDomain).mockResolvedValue({
      open: false,
      full: false
    } as Awaited<ReturnType<typeof getVisitedSignUpDomain>>)
    await expect(renderPage()).rejects.toThrow('REDIRECT:/')
  })
})
