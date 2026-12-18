/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'

import { withQueueRuntime } from '@/lib/testing/withQueueRuntime'

import Page from './page'

const mockDatabase = {}

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn(() => mockDatabase),
  getKysely: vi.fn(() => ({}))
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

const mockConfig = vi.hoisted(
  () => ({ push: undefined as unknown }) as Record<string, unknown>
)

vi.mock('@/lib/config', () => ({
  getConfig: () => mockConfig
}))

const mockGetSemanticLayer = vi.hoisted(() => vi.fn())
vi.mock('@/lib/services/search/semantic/semanticSearch', () => ({
  getSemanticLayer: mockGetSemanticLayer
}))

vi.mock('@/package.json', () => ({ default: { version: '9.8.7' } }))

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`Unexpected redirect to ${path}`)
  })
}))

describe('/admin/system', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      ACTIVITIES_PUBLIC_VALUE: 'public-value',
      ACTIVITIES_SECRET_TOKEN: 'secret-token'
    }
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('does not render environment variable names or values', async () => {
    const markup = renderToStaticMarkup(await Page())

    expect(markup).not.toContain('Environment Variables')
    expect(markup).not.toContain('ACTIVITIES_')
    expect(markup).not.toContain('ACTIVITIES_PUBLIC_VALUE')
    expect(markup).not.toContain('ACTIVITIES_SECRET_TOKEN')
    expect(markup).not.toContain('public-value')
    expect(markup).not.toContain('secret-token')
  })

  it('shows the version and one list of services, each with a status and a hint', async () => {
    mockConfig.push = undefined
    render(await Page())

    expect(screen.getByText('9.8.7')).toHaveClass('font-mono')
    const list = screen.getByRole('list', { name: 'Services' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('p')?.textContent)).toEqual([
      'Push notifications',
      'Email',
      'Media storage',
      'Job queue',
      'Semantic search'
    ])
    expect(rows[0]).toHaveTextContent('Off')
    expect(rows[0]).toHaveTextContent(
      'Not configured, so nobody gets browser notifications.'
    )
    // No stat tile or alert repeats what the list says.
    expect(
      document.querySelector('[data-slot="alert"]')
    ).not.toBeInTheDocument()
  })

  it('names the kind of each configured service, never its settings', async () => {
    Object.assign(mockConfig, {
      push: { vapidPublicKey: 'key' },
      email: { type: 'ses', serviceFromAddress: 'secret@mail.test' },
      mediaStorage: { type: 's3', bucket: 'secret-bucket' },
      queue: { type: 'database' },
      searchEmbeddings: { provider: 'gemini', apiKey: 'secret-key' }
    })
    mockGetSemanticLayer.mockResolvedValue({ provider: {} })
    const markup = renderToStaticMarkup(await Page())
    render(await Page())

    const rows = within(
      screen.getByRole('list', { name: 'Services' })
    ).getAllByRole('listitem')
    for (const row of rows) expect(row).toHaveTextContent(/On$/)
    expect(rows[1]).toHaveTextContent('Sent with Amazon SES.')
    expect(rows[2]).toHaveTextContent('S3 storage.')
    expect(rows[3]).toHaveTextContent(
      'Background jobs run through the database.'
    )
    expect(markup).not.toContain('secret')
    Object.assign(mockConfig, {
      push: undefined,
      email: undefined,
      mediaStorage: undefined,
      queue: undefined,
      searchEmbeddings: undefined
    })
  })

  it('shows the database queue when no queue is configured', async () => {
    render(await withQueueRuntime({ vercel: false }, () => Page()))

    const row = within(screen.getByRole('list', { name: 'Services' }))
      .getAllByRole('listitem')
      .find((item) => item.textContent?.startsWith('Job queue'))
    expect(row).toHaveTextContent(/On$/)
    expect(row).toHaveTextContent('Background jobs run through the database.')
  })

  it('says jobs run inline on Vercel when no queue is configured', async () => {
    render(await withQueueRuntime({ vercel: true }, () => Page()))

    const row = within(screen.getByRole('list', { name: 'Services' }))
      .getAllByRole('listitem')
      .find((item) => item.textContent?.startsWith('Job queue'))
    expect(row).toHaveTextContent(/Off$/)
    expect(row).toHaveTextContent(
      'Jobs run while each request waits and delayed jobs are dropped'
    )
  })

  it('keeps semantic search off until the database is set up for it', async () => {
    Object.assign(mockConfig, {
      searchEmbeddings: { provider: 'gemini', apiKey: 'secret-key' }
    })
    mockGetSemanticLayer.mockResolvedValue(null)
    render(await Page())

    const row = within(screen.getByRole('list', { name: 'Services' }))
      .getAllByRole('listitem')
      .find((item) => item.textContent?.startsWith('Semantic search'))
    expect(row).toHaveTextContent(/Off$/)
    expect(row).toHaveTextContent(
      'Configured, but the database is not set up for it'
    )
    Object.assign(mockConfig, { searchEmbeddings: undefined })
  })
})
