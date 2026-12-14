/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import {
  coveringWildcard,
  describeRuleDelete
} from '@/app/(timeline)/admin/federation/DeleteRuleForm'

import Page from './page'

const getDomainBlocks = vi.fn()
const getDomainAllows = vi.fn()
const getDomainFederationRuleStats = vi.fn()
const mockDatabase = {
  getDomainBlocks,
  getDomainAllows,
  getDomainFederationRuleStats
}

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => mockDatabase)
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => ({ allowMediaDomains: [] }))
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn().mockResolvedValue({
    user: { email: 'admin@llun.test' }
  })
}))

vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: vi.fn().mockResolvedValue({
    id: 'admin',
    email: 'admin@llun.test'
  })
}))

vi.mock('@/lib/services/serverSettings', () => ({
  getServerSettingsView: vi.fn().mockResolvedValue({
    settings: {
      federation: { mode: 'open', allowActorDomains: [] }
    },
    locks: {}
  })
}))

vi.mock('@/lib/components/admin/settings/FederationPolicyForm', () => ({
  FederationPolicyForm: () => <section aria-label="Federation policy form" />
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`Unexpected redirect to ${path}`)
  })
}))

vi.mock('@/app/(timeline)/admin/federation/actions', () => ({
  createDomainAllowAction: vi.fn(),
  createDomainBlockAction: vi.fn(),
  deleteDomainAllowAction: vi.fn(),
  deleteDomainBlockAction: vi.fn(),
  importKnownDomainBlocklistAction: vi.fn()
}))

const block = (
  id: string,
  domain: string,
  severity = 'suspend',
  rejectReports = false
) => ({
  id,
  domain,
  severity,
  rejectReports,
  publicComment: null
})

const renderPage = async (params: Record<string, string> = {}) =>
  render(await Page({ searchParams: Promise.resolve(params) }))

describe('/admin/federation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getDomainBlocks.mockResolvedValue([])
    getDomainAllows.mockResolvedValue([])
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 0,
      allows: 0,
      sourceBlocks: 0,
      sourceCounts: {}
    })
  })

  it('says how many domains are blocked, allowed and imported', async () => {
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 1204,
      allows: 3,
      sourceBlocks: 1000,
      sourceCounts: {}
    })
    await renderPage()

    expect(screen.getByText('Blocked domains').parentElement).toHaveTextContent(
      '1,204'
    )
    expect(screen.getByText('Allowed domains').parentElement).toHaveTextContent(
      '3'
    )
    expect(
      screen.getByText('Shared-list entries').parentElement
    ).toHaveTextContent('1,000')
  })

  it('shows an empty state for blocks and allows', async () => {
    await renderPage()

    expect(screen.getByText('No domains blocked')).toBeInTheDocument()
    expect(screen.getByText('No domains allowed')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Domain blocks' })).toBeNull()
  })

  it('has a labelled block form with the same field names', async () => {
    await renderPage()

    expect(
      screen.getByLabelText('Domain', { selector: '#block-domain' })
    ).toHaveAttribute('name', 'domain')
    expect(screen.getByLabelText('Severity')).toHaveAttribute(
      'name',
      'severity'
    )
    expect(screen.getByLabelText('Public comment')).toHaveAttribute(
      'name',
      'publicComment'
    )
    expect(screen.getByLabelText('Private comment')).toHaveAttribute(
      'name',
      'privateComment'
    )
    expect(screen.getByLabelText('Reject media')).toHaveAttribute(
      'name',
      'rejectMedia'
    )
    expect(screen.getByLabelText('Reject reports')).toHaveAttribute(
      'name',
      'rejectReports'
    )
    expect(screen.getByLabelText('Obfuscate')).toHaveAttribute(
      'name',
      'obfuscate'
    )
    expect(screen.getByRole('button', { name: 'Save block' })).toHaveAttribute(
      'type',
      'submit'
    )
  })

  it('describes the severity choice for assistive tech', async () => {
    await renderPage()

    expect(screen.getByLabelText('Severity')).toHaveAccessibleDescription(
      /Only Suspend rejects federation/
    )
  })

  it('lists blocks with a delete button named after the domain', async () => {
    getDomainBlocks.mockResolvedValue([
      block('b1', 'spam.example'),
      { ...block('b2', 'meh.example', 'silence'), publicComment: 'noisy' }
    ])
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 2,
      allows: 0,
      sourceBlocks: 0,
      sourceCounts: {}
    })
    await renderPage()

    const list = screen.getByRole('list', { name: 'Domain blocks' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByText('Silence · noisy')).toBeInTheDocument()
    expect(within(list).getByText('Suspend')).toBeInTheDocument()

    // Delete asks first.
    fireEvent.click(
      within(list).getByRole('button', {
        name: 'Delete block for spam.example'
      })
    )
    expect(
      screen.getByRole('dialog', { name: 'Delete the block for spam.example?' })
    ).toHaveTextContent(
      'This server federates with it again. If a block for *.example or a wider wildcard covers it, that block applies instead.'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // A Silence block never stopped federation: deleting it puts the
    // domain's posts back in search.
    fireEvent.click(
      within(list).getByRole('button', { name: 'Delete block for meh.example' })
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Delete the block for meh.example?'
    })
    expect(dialog).toHaveTextContent('Its posts show in search again.')
    expect(dialog).not.toHaveTextContent('federates with it again')
  })

  it('qualifies resumed federation in limited mode and covering allows', () => {
    expect(
      describeRuleDelete({
        kind: 'block',
        domain: 'bad.example',
        severity: 'suspend',
        federationMode: 'allowlist'
      })
    ).toContain('federates with it again only if it is allowed.')
    expect(
      describeRuleDelete({ kind: 'allow', domain: 'sub.example.com' })
    ).toContain(
      'unless it is among the Allowed servers above or an allow for *.example.com or a wider wildcard covers it.'
    )
  })

  it('names wider wildcards for a domain two labels down', () => {
    // *.example.com covers a.b.example.com as well as *.b.example.com does.
    expect(
      describeRuleDelete({
        kind: 'block',
        domain: 'a.b.example.com',
        severity: 'suspend'
      })
    ).toContain('a block for *.b.example.com or a wider wildcard covers it')
    expect(
      describeRuleDelete({ kind: 'block', domain: 'example', severity: 'noop' })
    ).toContain('If a block for * covers it')
    expect(describeRuleDelete({ kind: 'allow', domain: '*' })).toBe(
      'While the server federates only with allowed domains, it stops federating with this one, unless it is among the Allowed servers above.'
    )
  })

  it.each([
    ['sub.example.com', '*.example.com'],
    ['*.example.com', '*.com'],
    ['example.com', '*.com'],
    ['localhost', '*'],
    ['*', null]
  ])('names the wildcard that may cover %s', (domain, wildcard) => {
    expect(coveringWildcard(domain)).toBe(wildcard)
  })

  it.each([
    ['noop', false, 'The block and its note are removed.'],
    ['noop', true, 'Its reports reach you again.'],
    [
      'silence',
      true,
      'Its posts show in search again. Its reports reach you again.'
    ]
  ])(
    'describes deleting a %s block (reject reports: %s)',
    (severity, rejectReports, text) => {
      const description = describeRuleDelete({
        kind: 'block',
        domain: 'meh.example',
        severity,
        rejectReports
      })
      expect(description).toContain(text)
      expect(description).toContain(
        'If a block for *.example or a wider wildcard covers it, that block applies instead.'
      )
      expect(description).not.toContain('federates with it again')
    }
  )

  it('offers the first page when an offset is past the end of the list', async () => {
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 3,
      allows: 0,
      sourceBlocks: 0,
      sourceCounts: {}
    })
    await renderPage({ blockOffset: '100', allowOffset: '50' })

    expect(screen.getByText('This page is past the end')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to the first page' })
    ).toHaveAttribute('href', '/admin/federation?allowOffset=50')
    expect(screen.queryByText('No domains blocked')).not.toBeInTheDocument()
  })

  it('shows no pagination for a single page or an empty list', async () => {
    getDomainBlocks.mockResolvedValue([block('b1', 'spam.example')])
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 1,
      allows: 0,
      sourceBlocks: 0,
      sourceCounts: {}
    })
    await renderPage()

    expect(
      screen.queryByRole('navigation', { name: 'Domain blocks pagination' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('navigation', { name: 'Domain allows pagination' })
    ).not.toBeInTheDocument()
    expect(screen.getByText('No domains allowed')).toBeInTheDocument()
  })

  it('links to the next page of blocks and keeps the allow offset', async () => {
    getDomainBlocks.mockResolvedValue(
      Array.from({ length: 100 }, (_, i) => block(`b${i}`, `d${i}.example`))
    )
    getDomainFederationRuleStats.mockResolvedValue({
      blocks: 250,
      allows: 0,
      sourceBlocks: 0,
      sourceCounts: {}
    })
    await renderPage({ allowOffset: '100' })

    const nav = screen.getByRole('navigation', {
      name: 'Domain blocks pagination'
    })
    expect(
      within(nav).getByText('Showing 1-100 of 250 blocked domains')
    ).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: /Next/ })).toHaveAttribute(
      'href',
      '/admin/federation?blockOffset=100&allowOffset=100'
    )
    expect(within(nav).getByRole('button', { name: /Previous/ })).toBeDisabled()
  })

  it('starts from the first rule when an offset is not a safe integer', async () => {
    await renderPage({ blockOffset: '1e21', allowOffset: '9007199254740993' })

    // 1e21 as a bound parameter makes SQLite and PostgreSQL throw.
    expect(getDomainBlocks).toHaveBeenCalledWith({ limit: 100, offset: 0 })
    expect(getDomainAllows).toHaveBeenCalledWith({ limit: 100, offset: 0 })
  })

  it('shows a saved status as a success alert and a failure as an error', async () => {
    const { unmount } = await renderPage({ status: 'block-saved' })
    expect(
      screen.getByText('Domain block saved').closest('[data-slot="alert"]')
    ).toHaveAttribute('data-tone', 'success')
    unmount()

    await renderPage({ status: 'invalid-block-domain' })
    expect(
      screen
        .getByText('Enter a valid domain to block')
        .closest('[data-slot="alert"]')
    ).toHaveAttribute('data-tone', 'error')
  })

  it('reports how many entries an import added', async () => {
    await renderPage({ status: 'imported-1-2-3' })

    expect(
      screen.getByText('Imported 1 new block, updated 2, skipped 3')
    ).toBeInTheDocument()
  })
})
