/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import type { MockInstance } from 'vitest'

import { PRICES_NEED } from '@/lib/services/billing/priceTerms'
import type { PaidSignUpSetup } from '@/lib/services/billing/setup'
import type {
  AdminDomainDetail,
  ServerIdentityView
} from '@/lib/services/domains/adminDomainTypes'
import type { AdminRule } from '@/lib/services/rules/adminRule'
import { hydrateServerHtml } from '@/lib/testing/hydrateServerHtml'
import { withTimeZone } from '@/lib/testing/withTimeZone'

import { type DomainPageScope, DomainSettings } from './DomainSettings'

/** Match the element whose own text content is `text`, even when a child span splits it. */
const byContent = (text: string) => (_: string, el: Element | null) =>
  el?.textContent === text &&
  !Array.from(el.children).some((child) => child.textContent === text)

const mockUpdate = vi.fn()
const mockIdentity = vi.fn()
const mockPolicies = vi.fn()
const mockSetStatus = vi.fn()
const mockCheck = vi.fn()
const mockRemove = vi.fn()
const mockPush = vi.fn()
const mockFeatures = vi.fn()
const mockPaidPlan = vi.fn()
const mockCreateRule = vi.fn()
const mockUpdateRule = vi.fn()
const mockDeleteRule = vi.fn()
const mockGetRules = vi.fn()

vi.mock('@/lib/client', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/client/adminDomains')
  >('@/lib/client/adminDomains')
  return {
    AdminDomainRequestError: actual.AdminDomainRequestError,
    updateAdminDomainIdentity: (...args: unknown[]) => mockIdentity(...args),
    updateAdminDomainPolicies: (...args: unknown[]) => mockPolicies(...args),
    updateAdminDomainRegistrations: (...args: unknown[]) => mockUpdate(...args),
    setAdminDomainStatus: (...args: unknown[]) => mockSetStatus(...args),
    checkAdminDomain: (...args: unknown[]) => mockCheck(...args),
    removeAdminDomain: (...args: unknown[]) => mockRemove(...args),
    updateAdminDomainFeatures: (...args: unknown[]) => mockFeatures(...args),
    updateAdminDomainPaidPlan: (...args: unknown[]) => mockPaidPlan(...args),
    createServerRule: (...args: unknown[]) => mockCreateRule(...args),
    updateServerRule: (...args: unknown[]) => mockUpdateRule(...args),
    deleteServerRule: (...args: unknown[]) => mockDeleteRule(...args),
    getServerRules: (...args: unknown[]) => mockGetRules(...args)
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() })
}))

vi.mock('@/lib/components/page-header', () => ({
  PageHeader: ({
    title,
    description
  }: {
    title: React.ReactNode
    description: React.ReactNode
  }) => (
    <header>
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  )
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
  profiles: 34,
  signupsOpen: true,
  allowedEmails: ['ana@mail.example'],
  allowExistingUsers: true,
  blueskyHostingPolicy: null,
  blueskyHostingAllowEmails: null,
  blueskyHostingAllowActors: null,
  blueskyBareHandleHolder: null,
  blueskyClientSignIn: null,
  signupPlan: null,
  signupDailyLimit: null,
  paidSignUpSetup: null,
  lastCheckedAt: Date.UTC(2026, 9, 18),
  lastCheck: {
    passed: true,
    reason: 'passed',
    items: [
      { key: 'dns', status: 'passed' },
      { key: 'tls', status: 'passed' },
      { key: 'host', status: 'passed' }
    ]
  }
}

const SERVER: ServerIdentityView = {
  name: 'Activities',
  description: 'Posts from the server.',
  contactEmail: 'hello@social.example',
  contactAccount: '@llun@social.example',
  terms: { set: true, updatedAt: Date.UTC(2026, 9, 12, 12) },
  privacy: { set: false, updatedAt: null }
}

const rule = (overrides: Partial<AdminRule>): AdminRule => ({
  id: 'rule-1',
  domain: null,
  text: 'Be kind to everyone',
  hint: '',
  position: 0,
  ...overrides
})

const SCOPE: DomainPageScope = {
  serverRules: [
    rule({ id: 's1' }),
    rule({ id: 's2', text: 'No spam', position: 1 })
  ],
  ownRules: [],
  announcements: [],
  allDomainsAnnouncements: 0,
  serverFeatures: { fitness: true, explore: true, messages: true },
  openReports: 0,
  currentTime: Date.UTC(2026, 9, 21)
}

const renderPage = (
  domain: AdminDomainDetail,
  scope: Partial<DomainPageScope> = {}
) =>
  render(
    <DomainSettings
      domain={domain}
      primaryDomain="social.example"
      server={SERVER}
      scope={{ ...SCOPE, ...scope }}
      pdsHostname={null}
    />
  )

// Every box's footer button reads "Save": find it in the box's own section.
const sectionOf = (heading: string) =>
  screen
    .getByRole('heading', { level: 3, name: heading })
    .closest('section') as HTMLElement
const saveIn = (heading: string) =>
  within(sectionOf(heading)).getByRole('button', { name: 'Save' })
const querySaveIn = (heading: string) =>
  within(sectionOf(heading)).queryByRole('button', { name: 'Save' })

describe('DomainSettings', () => {
  beforeEach(() => {
    mockUpdate.mockReset()
    mockIdentity.mockReset()
    mockPolicies.mockReset()
    mockSetStatus.mockReset()
    mockCheck.mockReset()
    mockRemove.mockReset()
    mockPush.mockReset()
  })

  it('shows the header with its badges and the profile count', () => {
    renderPage(RUN)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /run\.example.*Reachable.*On/
    )
    expect(screen.getByText(/run\.example · 34 profiles/)).toBeInTheDocument()
  })

  it('groups the boxes under three headings, each footer button reading Save', () => {
    renderPage(RUN)
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual(['Access', 'What people see', 'Moderation'])
    expect(saveIn('Bluesky handle')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Save .+/ })
    ).not.toBeInTheDocument()
  })

  it('saves the Registrations box', async () => {
    mockUpdate.mockImplementation(async (_domain, values) => ({
      ...RUN,
      ...values
    }))
    renderPage(RUN)
    const save = saveIn('Registrations')
    expect(save).toBeDisabled()

    fireEvent.click(screen.getByRole('switch', { name: 'Sign-ups open' }))
    fireEvent.change(screen.getByLabelText('Allowed email addresses'), {
      target: { value: 'ana@mail.example\nben@mail.example' }
    })
    fireEvent.click(save)

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith('run.example', {
        signupsOpen: false,
        allowedEmails: ['ana@mail.example', 'ben@mail.example'],
        allowExistingUsers: true
      })
    )
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('keeps "Existing users can add profiles" on for an env domain and never sends it', async () => {
    mockUpdate.mockImplementation(async () => ({ ...RUN, source: 'env' }))
    renderPage({ ...RUN, source: 'env', lastCheck: null })
    const existing = screen.getByRole('switch', {
      name: 'Existing users can add profiles here'
    })
    expect(existing).toBeChecked()
    expect(existing).toBeDisabled()
    expect(
      screen.getByText(
        /joined through another domain can add a profile here only while this domain's sign-ups would admit them/
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(/is set in ACTIVITIES_TRUSTED_HOSTS, so it is always on/)
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: 'Sign-ups open' }))
    fireEvent.click(saveIn('Registrations'))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled())
    expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('allowExistingUsers')
  })

  it('sends the primary to Server settings and says it cannot be turned off', () => {
    renderPage({ ...RUN, domain: 'social.example', source: 'primary' })
    for (const link of screen.getAllByRole('link', {
      name: 'Open Server settings'
    })) {
      expect(link).toHaveAttribute('href', '/admin/instance')
    }
    expect(
      screen.getByText(
        'The primary domain, social.example, can’t be turned off.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Turn off/ })).toBeNull()
  })

  it('turns an added domain off, then on again', async () => {
    mockSetStatus.mockImplementation(async (_domain, status) => ({
      ...RUN,
      status
    }))
    renderPage(RUN)
    fireEvent.click(
      screen.getByRole('button', { name: 'Turn off run.example' })
    )
    await waitFor(() =>
      expect(mockSetStatus).toHaveBeenCalledWith('run.example', 'off')
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Turn on run.example' })
    )
    await waitFor(() =>
      expect(mockSetStatus).toHaveBeenCalledWith('run.example', 'on')
    )
  })

  it('shows the failed check when turning on is refused', async () => {
    const { AdminDomainRequestError } =
      await import('@/lib/client/adminDomains')
    const failed: AdminDomainDetail = {
      ...RUN,
      status: 'off',
      lastCheck: {
        passed: false,
        reason: 'host-header',
        items: [
          { key: 'dns', status: 'passed' },
          { key: 'tls', status: 'passed' },
          { key: 'host', status: 'failed' }
        ]
      }
    }
    mockSetStatus.mockRejectedValue(
      new AdminDomainRequestError(
        'The domain did not pass the check, so it stays off.',
        'check-failed',
        failed
      )
    )
    renderPage({ ...RUN, status: 'off' })
    fireEvent.click(screen.getByRole('button', { name: 'Turn on run.example' }))
    expect(
      await screen.findByText(
        'The domain did not pass the check, so it stays off.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText('run.example does not reach this server')
    ).toBeInTheDocument()
    // A request failure is an Alert whose Retry repeats the turn on.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mockSetStatus).toHaveBeenCalledTimes(2))
    expect(mockSetStatus).toHaveBeenLastCalledWith('run.example', 'on')
  })

  it('retries a failed turn off as a turn off', async () => {
    mockSetStatus.mockRejectedValue(new Error('Failed to change the domain.'))
    renderPage(RUN)
    fireEvent.click(
      screen.getByRole('button', { name: 'Turn off run.example' })
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mockSetStatus).toHaveBeenCalledTimes(2))
    expect(mockSetStatus).toHaveBeenLastCalledWith('run.example', 'off')
  })

  it('retries a failed remove as a remove', async () => {
    mockRemove.mockRejectedValue(new Error('Failed to remove the domain.'))
    renderPage({ ...RUN, status: 'off', profiles: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(2))
    expect(mockSetStatus).not.toHaveBeenCalled()
  })

  it('removes an off domain with no profiles', async () => {
    mockRemove.mockResolvedValue(undefined)
    renderPage({ ...RUN, status: 'off', profiles: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/domains'))
  })

  it('offers no Remove while the domain has profiles', () => {
    renderPage({ ...RUN, status: 'off' })
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  it('checks again', async () => {
    mockCheck.mockResolvedValue({
      ...RUN,
      lastCheck: { ...RUN.lastCheck!, passed: false, reason: 'other-server' }
    })
    renderPage(RUN)
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(
      await screen.findByText('run.example does not reach this server')
    ).toBeInTheDocument()
  })

  it('keeps keyboard focus on Check again through the first check', async () => {
    mockCheck.mockResolvedValue(RUN)
    renderPage({ ...RUN, lastCheck: null, lastCheckedAt: null })
    const button = screen.getByRole('button', { name: 'Check again' })
    button.focus()
    fireEvent.click(button)
    await screen.findByText('run.example reaches this server')
    expect(screen.getByRole('button', { name: 'Check again' })).toBe(button)
    expect(button).toHaveFocus()
  })

  it('shows a failed check request as an Alert that checks again', async () => {
    mockCheck.mockRejectedValue(new Error('Failed to check the domain.'))
    renderPage(RUN)
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Failed to check the domain.')
    expect(alert.closest('[data-slot=frame]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(2))
  })

  describe('Identity', () => {
    const OWN: AdminDomainDetail = {
      ...RUN,
      name: 'Run Club',
      description: 'Runners.',
      contactEmail: 'hello@run.example'
    }

    it('shows the server values disabled while "Same as server" is on', () => {
      renderPage(RUN)
      expect(
        screen.getByText(
          (_, el) =>
            el?.tagName === 'P' &&
            el.textContent ===
              'What visitors to run.example see as the name of this server.'
        )
      ).toBeInTheDocument()
      expect(screen.getByLabelText('Name')).toHaveValue('Activities')
      expect(screen.getByLabelText('Name')).toBeDisabled()
      expect(screen.getByLabelText('Contact email')).toHaveValue(
        'hello@social.example'
      )
      expect(screen.getByText('@llun@social.example')).toBeInTheDocument()
      expect(screen.getByText('Same for every domain.')).toBeInTheDocument()
      expect(
        // Identity, Terms and privacy, Rules, Features, Bluesky handle and
        // Paid plan each say it.
        screen.getAllByText(
          (_, el) =>
            el?.tagName === 'P' &&
            el.textContent === 'Changes apply to run.example only.'
        )
      ).toHaveLength(6)
      expect(saveIn('Identity')).toBeDisabled()
    })

    it('keeps the draft text when the switch is toggled', () => {
      renderPage(OWN)
      const name = screen.getByLabelText('Name')
      fireEvent.change(name, { target: { value: 'Run Crew' } })
      const same = screen.getByRole('switch', {
        name: 'Name: Same as server'
      })
      fireEvent.click(same)
      expect(screen.getByLabelText('Name')).toHaveValue('Activities')
      expect(screen.getByLabelText('Name')).toBeDisabled()
      fireEvent.click(same)
      expect(screen.getByLabelText('Name')).toHaveValue('Run Crew')
    })

    it('blocks a blank override and says why', () => {
      renderPage(RUN)
      fireEvent.click(
        screen.getByRole('switch', { name: 'Name: Same as server' })
      )
      expect(screen.getByLabelText('Name')).toHaveValue('')
      expect(saveIn('Identity')).toBeDisabled()
      expect(
        screen.getByText(/Enter a value or use Same as server/)
      ).toBeInTheDocument()
    })

    it('saves trimmed text and null for Same as server', async () => {
      mockIdentity.mockImplementation(async (_domain, values) => ({
        ...RUN,
        ...values
      }))
      renderPage(RUN)
      fireEvent.click(
        screen.getByRole('switch', { name: 'Name: Same as server' })
      )
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: '  Run Club ' }
      })
      fireEvent.click(saveIn('Identity'))
      await waitFor(() =>
        expect(mockIdentity).toHaveBeenCalledWith('run.example', {
          name: 'Run Club',
          description: null,
          contactEmail: null
        })
      )
      expect(await screen.findByText('Saved')).toBeInTheDocument()
    })

    it('sends null for a field that is switched back to Same as server', async () => {
      mockIdentity.mockImplementation(async (_domain, values) => ({
        ...OWN,
        ...values
      }))
      renderPage(OWN)
      fireEvent.click(
        screen.getByRole('switch', { name: 'Description: Same as server' })
      )
      fireEvent.click(saveIn('Identity'))
      await waitFor(() =>
        expect(mockIdentity).toHaveBeenCalledWith('run.example', {
          name: 'Run Club',
          description: null,
          contactEmail: 'hello@run.example'
        })
      )
    })
  })

  describe('Terms and privacy', () => {
    it('says what the server has and links to Server settings', () => {
      renderPage(RUN)
      expect(
        screen.getByText(
          (_, el) =>
            el?.tagName === 'P' &&
            el.textContent ===
              'Shown on run.example/terms-of-service and run.example/privacy-policy and linked from sign-up.'
        )
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          (_, el) =>
            el?.tagName === 'P' &&
            el.textContent ===
              'Using the server terms of service. Last updated 12 Oct 2026. Edit in Server settings'
        )
      ).toBeInTheDocument()
      expect(
        screen.getByText(/The server has no privacy policy\./)
      ).toBeInTheDocument()
      expect(
        screen.getAllByRole('link', { name: 'Edit in Server settings' })
      ).toHaveLength(2)
      expect(saveIn('Terms and privacy')).toBeDisabled()
    })

    it('keeps the draft text when the switch is toggled', () => {
      renderPage({ ...RUN, termsOfService: '# Own terms' })
      const textarea = screen.getByLabelText('Terms of service')
      fireEvent.change(textarea, { target: { value: '# Edited' } })
      const same = screen.getByRole('switch', {
        name: 'Terms of service: Same as server'
      })
      fireEvent.click(same)
      expect(screen.queryByLabelText('Terms of service')).toBeNull()
      fireEvent.click(same)
      expect(screen.getByLabelText('Terms of service')).toHaveValue('# Edited')
    })

    it('blocks a blank override', () => {
      renderPage(RUN)
      fireEvent.click(
        screen.getByRole('switch', { name: 'Privacy policy: Same as server' })
      )
      expect(saveIn('Terms and privacy')).toBeDisabled()
      expect(
        screen.getByText(/Enter a value or use Same as server/)
      ).toBeInTheDocument()
    })

    it('saves its own text and null for the other policy', async () => {
      mockPolicies.mockImplementation(async (_domain, values) => ({
        ...RUN,
        ...values,
        termsOfServiceUpdatedAt: Date.UTC(2026, 9, 20, 12)
      }))
      renderPage(RUN)
      fireEvent.click(
        screen.getByRole('switch', { name: 'Terms of service: Same as server' })
      )
      fireEvent.change(screen.getByLabelText('Terms of service'), {
        target: { value: '# Terms' }
      })
      fireEvent.click(saveIn('Terms and privacy'))
      await waitFor(() =>
        expect(mockPolicies).toHaveBeenCalledWith('run.example', {
          termsOfService: '# Terms',
          privacyPolicy: null
        })
      )
      expect(await screen.findByText('Saved')).toBeInTheDocument()
      expect(
        screen.getByText(
          (_, el) =>
            el?.tagName === 'P' &&
            el.textContent === 'Markdown. Last updated 20 Oct 2026.'
        )
      ).toBeInTheDocument()
    })
  })

  describe('primary domain', () => {
    const PRIMARY: AdminDomainDetail = {
      ...RUN,
      domain: 'social.example',
      source: 'primary'
    }

    it('shows an info alert above read-only boxes with no save bars', () => {
      renderPage(PRIMARY)
      const alert = screen.getByText(
        'The primary domain uses the server’s identity, terms and privacy, rules and features.'
      )
      expect(
        screen.getByText(
          'Edit them on Admin › Server settings, and the rules on Admin › Server rules.'
        )
      ).toBeInTheDocument()
      const identity = screen.getByRole('heading', { name: 'Identity' })
      expect(
        alert.compareDocumentPosition(identity) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(screen.getByLabelText('Name')).toBeDisabled()
      expect(screen.getByLabelText('Name')).toHaveValue('Activities')
      expect(
        screen.queryByRole('switch', { name: /Same as server/ })
      ).toBeNull()
      expect(querySaveIn('Identity')).toBeNull()
      expect(querySaveIn('Terms and privacy')).toBeNull()
    })
  })

  describe('step 5 boxes', () => {
    const headings = () =>
      screen
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)

    it('adds Rules, Announcements, Features and Reports after Terms and privacy, before Turn off domain', () => {
      renderPage(RUN)
      const names = headings()
      const order = [
        'Terms and privacy',
        'Rules',
        'Announcements',
        'Features',
        'Reports',
        'Turn off domain'
      ]
      expect(names.filter((name) => order.includes(name ?? ''))).toEqual(order)
    })

    it('gives an added domain editable rules, feature switches and its counts', () => {
      renderPage(RUN, {
        openReports: 3,
        allDomainsAnnouncements: 1,
        ownRules: [
          rule({
            id: 'o1',
            domain: 'run.example',
            text: 'Own rule',
            position: 0
          })
        ]
      })
      expect(screen.getByRole('textbox', { name: 'Rule 3 text' })).toHaveValue(
        'Own rule'
      )
      expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument()
      expect(saveIn('Features')).toBeInTheDocument()
      expect(screen.getByRole('switch', { name: /Fitness/ })).toBeEnabled()
      expect(
        screen.getByText(
          byContent('3 open reports about profiles on run.example')
        )
      ).toBeInTheDocument()
      expect(
        screen.getByText(/Also showing 1 announcement for all domains/)
      ).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'New announcement for run.example' })
      ).toHaveAttribute('href', '/admin/announcements?domain=run.example')
    })

    it('keeps the primary domain read-only: server rules, On/Off badges, no save bars', () => {
      renderPage(
        { ...RUN, domain: 'social.example', source: 'primary' },
        {
          openReports: 1,
          serverFeatures: { fitness: true, explore: false, messages: true }
        }
      )
      expect(
        screen.getByText(
          'The primary domain has no rules of its own. These are the server rules.'
        )
      ).toBeInTheDocument()
      expect(querySaveIn('Rules')).toBeNull()
      expect(querySaveIn('Features')).toBeNull()
      expect(
        screen.getAllByRole('link', { name: 'Edit in Server settings' }).length
      ).toBeGreaterThan(0)
      // Announcements and Reports stay available on the primary.
      expect(
        screen.getByRole('link', {
          name: 'New announcement for social.example'
        })
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          byContent('1 open report about profiles on social.example')
        )
      ).toBeInTheDocument()
    })

    it('shows the same boxes for an env domain', () => {
      renderPage({ ...RUN, source: 'env' })
      expect(saveIn('Rules')).toBeVisible()
      expect(saveIn('Features')).toBeVisible()
    })
  })

  // The last check ran at midnight UTC on 18 Oct, 8 PM on 17 Oct in New York.
  it('hydrates the server-rendered UTC check time without a mismatch, then shows local time', async () => {
    await withTimeZone('America/New_York', async () => {
      let consoleError: MockInstance<typeof console.error> | undefined
      let hydrated: Awaited<ReturnType<typeof hydrateServerHtml>> | undefined
      try {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        hydrated = await hydrateServerHtml(
          <DomainSettings
            domain={RUN}
            primaryDomain="social.example"
            server={SERVER}
            scope={SCOPE}
            pdsHostname={null}
          />
        )

        expect(hydrated.serverHtml).toContain('18 Oct 2026, 00:00')
        expect(hydrated.onRecoverableError).not.toHaveBeenCalled()
        expect(consoleError).not.toHaveBeenCalled()
        expect(hydrated.container).toHaveTextContent(
          'Last checked 17 Oct 2026, 20:00.'
        )
        expect(hydrated.container.querySelector('time')).toHaveAttribute(
          'datetime',
          '2026-10-18T00:00:00.000Z'
        )
      } finally {
        consoleError?.mockRestore()
        hydrated?.unmount()
      }
    })
  })

  describe('Paid plan', () => {
    const setup = (missing: string[] = []): PaidSignUpSetup => ({
      requirements: (
        ['secret-key', 'prices', 'terms-of-service', 'email-sender'] as const
      ).map((key) => ({ key, done: !missing.includes(key) })),
      ready: missing.length === 0
    })
    const PAID: AdminDomainDetail = {
      ...RUN,
      signupPlan: 'shared',
      contactProfile: 'team@run.example',
      emailFromAddress: 'noreply@run.example',
      paidSignUpSetup: setup()
    }

    it('says nothing about a setup while sign-ups are free', () => {
      renderPage(RUN)
      expect(screen.getByLabelText('Plan')).toHaveValue('')
      expect(screen.queryByLabelText('Contact profile')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Setup' })).toBeNull()
      expect(screen.queryByText(/Paid sign-ups/)).toBeNull()
    })

    it('has no plan to set on the primary domain', () => {
      renderPage({ ...RUN, source: 'primary' })
      expect(screen.queryByLabelText('Plan')).toBeNull()
    })

    it('names the prices Stripe has', () => {
      render(
        <DomainSettings
          domain={PAID}
          primaryDomain="social.example"
          server={SERVER}
          scope={SCOPE}
          pdsHostname={null}
          planPrices={{
            month: { amount: 300, currency: 'USD' },
            year: { amount: 3600, currency: 'USD' }
          }}
        />
      )
      expect(
        screen.getByText(/Prices come from Stripe: \$3 a month, \$36 a year\./)
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          `Members cannot buy more storage until ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES, ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH and ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR are set, both prices active in Stripe${PRICES_NEED}.`
        )
      ).toBeInTheDocument()
    })

    it('says what members pay for more storage', () => {
      render(
        <DomainSettings
          domain={PAID}
          primaryDomain="social.example"
          server={SERVER}
          scope={SCOPE}
          pdsHostname={null}
          storageStepBytes={4 * 1024 ** 3}
          storagePrices={{
            month: { amount: 300, currency: 'USD' },
            year: { amount: 3600, currency: 'USD' }
          }}
        />
      )
      expect(
        screen.getByText(
          'Members can add storage, for every 4 GB: $3 a month, $36 a year.'
        )
      ).toBeInTheDocument()
    })

    it('lists what is done and what is missing, and where to set it', () => {
      renderPage({
        ...PAID,
        paidSignUpSetup: setup(['prices', 'terms-of-service'])
      })
      expect(
        screen.getByText('Paid sign-ups are closed: 2 things are missing')
      ).toBeInTheDocument()
      expect(sectionOf('Setup')).toHaveTextContent('2 of 4 done')
      expect(
        within(sectionOf('Setup'))
          .getAllByRole('listitem')
          .map((item) => item.textContent)
      ).toEqual([
        'Stripe keyACTIVITIES_BILLING_STRIPE_SECRET_KEYDone',
        `Monthly and yearly priceACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH and ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR, both active in Stripe${PRICES_NEED}Missing`,
        'Its own terms of serviceTerms and privacy, on this pageMissing',
        'Sender addressPaid plan, on this pageDone'
      ])
    })

    it.each([
      [{}, null],
      [
        { signupsOpen: false },
        'Turn on “Sign-ups open” under Registrations to let people join.'
      ],
      [
        { status: 'off' as const },
        'Turn on the domain, and “Sign-ups open” under Registrations, to let people join.'
      ]
    ])('says what is left once the setup is done: %o', (patch, text) => {
      renderPage({ ...PAID, ...patch })
      const title = 'Everything for paid sign-ups is set up'
      if (text === null) expect(screen.queryByText(title)).toBeNull()
      else {
        expect(screen.getByText(title)).toBeInTheDocument()
        expect(screen.getByText(text)).toBeInTheDocument()
      }
    })

    it('saves the plan with its number, contact and sender, and takes over the new setup', async () => {
      mockPaidPlan.mockResolvedValue({
        ...PAID,
        signupDailyLimit: 20,
        paidSignUpSetup: setup(['prices'])
      })
      renderPage(RUN)
      fireEvent.change(screen.getByLabelText('Plan'), {
        target: { value: 'shared' }
      })
      expect(screen.getByLabelText('New members a day')).toHaveValue(50)
      fireEvent.change(screen.getByLabelText('New members a day'), {
        target: { value: '20' }
      })
      fireEvent.change(screen.getByLabelText('Contact profile'), {
        target: { value: ' team@run.example ' }
      })
      fireEvent.change(screen.getByLabelText('Sender address'), {
        target: { value: 'noreply@run.example' }
      })
      fireEvent.click(saveIn('Paid plan'))

      expect(
        await screen.findByText('Paid sign-ups are closed: 1 thing is missing')
      ).toBeInTheDocument()
      expect(mockPaidPlan).toHaveBeenCalledExactlyOnceWith('run.example', {
        signupPlan: 'shared',
        signupDailyLimit: 20,
        contactProfile: 'team@run.example',
        emailFromAddress: 'noreply@run.example'
      })
      expect(sectionOf('Identity')).toHaveTextContent('@team@run.example')
      expect(sectionOf('Identity')).toHaveTextContent('Set under Paid plan.')
    })

    it.each(['', '0', '1.5', '10001'])(
      'does not save %o new members a day',
      (value) => {
        renderPage(PAID)
        fireEvent.change(screen.getByLabelText('New members a day'), {
          target: { value }
        })
        expect(saveIn('Paid plan')).toBeDisabled()
        expect(sectionOf('Paid plan')).toHaveTextContent(
          'New members a day must be from 1 to 10000'
        )
      }
    )

    it('makes sign-ups free again and leaves the rest as it is', async () => {
      mockPaidPlan.mockResolvedValue(RUN)
      renderPage(PAID)
      fireEvent.change(screen.getByLabelText('Plan'), { target: { value: '' } })
      fireEvent.click(saveIn('Paid plan'))
      await waitFor(() =>
        expect(mockPaidPlan).toHaveBeenCalledExactlyOnceWith('run.example', {
          signupPlan: null
        })
      )
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Setup' })).toBeNull()
      )
    })

    it('says why a contact profile was refused', async () => {
      mockPaidPlan.mockRejectedValue(new Error('No such profile here.'))
      renderPage(PAID)
      fireEvent.change(screen.getByLabelText('Contact profile'), {
        target: { value: 'nobody@run.example' }
      })
      fireEvent.click(saveIn('Paid plan'))
      expect(
        await within(sectionOf('Paid plan')).findByText('No such profile here.')
      ).toBeInTheDocument()
    })
  })
})
