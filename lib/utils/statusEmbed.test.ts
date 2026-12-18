import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'

import { buildStatusEmbedCode, buildStatusEmbedLinks } from './statusEmbed'

const PUBLIC_ID = '0191eb7e-8c54-7243-b921-94efd7d5d345'

const note = (overrides: Record<string, unknown> = {}) =>
  ({
    id: `https://llun.test/users/test1/statuses/${PUBLIC_ID}`,
    publicId: PUBLIC_ID,
    url: `https://llun.test/@test1/${PUBLIC_ID}`,
    type: StatusType.enum.Note,
    actorId: 'https://llun.test/users/test1',
    actor: { username: 'test1', domain: 'llun.test', name: 'Test One' },
    isLocalActor: true,
    ...overrides
  }) as unknown as Status

const hash = () => 'a'.repeat(64)

describe('buildStatusEmbedLinks', () => {
  it("puts every link on the author's own domain", () => {
    expect(buildStatusEmbedLinks(note(), hash)).toEqual({
      statusUrl: `https://llun.test/@test1/${PUBLIC_ID}`,
      embedUrl: `https://llun.test/embed/@test1/${PUBLIC_ID}`,
      scriptUrl: 'https://llun.test/embed.js',
      authorName: 'Test One'
    })
  })

  it('uses http for a localhost domain and the username without a name', () => {
    const links = buildStatusEmbedLinks(
      note({
        actor: { username: 'test1', domain: 'localhost:3000', name: '' }
      }),
      hash
    )
    expect(links?.embedUrl).toBe(
      `http://localhost:3000/embed/@test1/${PUBLIC_ID}`
    )
    expect(links?.authorName).toBe('test1')
  })

  it('embeds the boosted post for a repost', () => {
    const links = buildStatusEmbedLinks(
      note({
        type: StatusType.enum.Announce,
        actor: { username: 'booster', domain: 'llun.test' },
        originalStatus: note()
      }),
      hash
    )
    expect(links?.embedUrl).toBe(`https://llun.test/embed/@test1/${PUBLIC_ID}`)
  })

  it('is null for a post without an author', () => {
    expect(buildStatusEmbedLinks(note({ actor: null }), hash)).toBeNull()
  })
})

describe('buildStatusEmbedCode', () => {
  it('builds the blockquote and script snippet, escaping every value', () => {
    expect(
      buildStatusEmbedCode({
        statusUrl: 'https://llun.test/@test1/1',
        embedUrl: 'https://llun.test/embed/@test1/1',
        scriptUrl: 'https://llun.test/embed.js',
        authorName: 'Ada "<b>" & co'
      })
    ).toBe(
      '<blockquote class="activities-embed" data-embed-url="https://llun.test/embed/@test1/1"><a href="https://llun.test/@test1/1">Post by Ada &quot;&lt;b&gt;&quot; &amp; co</a></blockquote><script src="https://llun.test/embed.js" async></script>'
    )
  })
})
