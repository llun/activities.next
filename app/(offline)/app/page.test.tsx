import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'

import { generateMetadata } from './page'

vi.mock('@/app/(nosidebar)/getAuthLogoSrc', () => ({
  getAuthLogoSrc: vi.fn()
}))

vi.mock('@/lib/components/offline/OfflineAppShell', () => ({
  OfflineAppShell: () => null
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi.fn()
}))

describe('/app metadata', () => {
  it.each([
    { name: 'Activities.next', shortName: null, expected: 'Activities' },
    { name: 'Activities.next', shortName: 'Runs', expected: 'Runs' }
  ])(
    'is titled only $expected for $name with short name $shortName',
    async ({ name, shortName, expected }) => {
      vi.mocked(getVisitedDomainIdentity).mockResolvedValue({
        domain: 'test.llun.dev',
        name,
        shortName
      } as unknown as Awaited<ReturnType<typeof getVisitedDomainIdentity>>)

      expect(await generateMetadata()).toEqual({
        title: { absolute: expected }
      })
    }
  )
})
