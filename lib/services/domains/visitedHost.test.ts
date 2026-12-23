import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'

import { getVisitedBrandAssetSrc, getVisitedNamedHost } from './visitedHost'

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://main.example',
  getConfig: () => ({ host: 'main.example' })
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn()
}))

const visit = (domain: string, isPaid: boolean) =>
  vi
    .mocked(getVisitedDomainIdentity)
    .mockResolvedValue({ domain, isPaid } as Awaited<
      ReturnType<typeof getVisitedDomainIdentity>
    >)

describe('visitedHost', () => {
  it('never names the configured host on a paid domain', async () => {
    visit('paid.example', true)

    await expect(getVisitedNamedHost()).resolves.toBe('paid.example')
    await expect(getVisitedBrandAssetSrc('/logo-nav.png')).resolves.toBe(
      '/logo-nav.png'
    )
  })

  it.each(['main.example', 'alias.example'])(
    'keeps the configured host on %s',
    async (domain) => {
      visit(domain, false)

      await expect(getVisitedNamedHost()).resolves.toBe('main.example')
      await expect(getVisitedBrandAssetSrc('/logo-nav.png')).resolves.toBe(
        'https://main.example/logo-nav.png'
      )
    }
  )
})
