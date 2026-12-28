import { buildGalleryCardMetadata } from './galleryCardMetadata'

const hosts = vi.hoisted(() => ({
  host: 'llun.test',
  trustedHosts: ['paid.example']
}))
vi.mock('@/lib/config', () => ({ getConfig: () => hosts }))
vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  getServedHostConfig: () => hosts
}))

describe('buildGalleryCardMetadata', () => {
  it.each([
    {
      description: 'an upload stored under the server’s address',
      url: 'https://llun.test/api/v1/files/medias/owl.webp',
      expected: 'https://paid.example/api/v1/files/medias/owl.webp'
    },
    {
      description: 'a picture kept elsewhere',
      url: 'https://media.test/owl.webp',
      expected: 'https://media.test/owl.webp'
    }
  ])('on a domain of its own, addresses $description', ({ url, expected }) => {
    const metadata = buildGalleryCardMetadata({
      title: 'Owl',
      description: '1 photo',
      image: { url, width: 400, height: 300, alt: 'An owl' },
      siteName: 'Paid',
      pageUrl: 'https://paid.example/@ann@paid.example/species/strix-aluco'
    })
    const images = [{ url: expected, width: 400, height: 300, alt: 'An owl' }]
    expect(metadata.openGraph?.images).toEqual(images)
    expect(metadata.twitter?.images).toEqual(images)
  })
})
