import { getConfig } from '@/lib/config'
import { StatusNote, StatusPoll, StatusType } from '@/lib/types/domain/status'
import { getStatusWireContent } from '@/lib/utils/getStatusWireContent'
import { getHashtags } from '@/lib/utils/text/getHashtags'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(),
  buildBaseURL: (host: string) =>
    host.includes('://') ? host : `https://${host}`
}))

const mockGetConfig = vi.mocked(getConfig)

const makeNote = (overrides: Partial<StatusNote> = {}): StatusNote =>
  ({
    id: 'https://second.example/users/alice/statuses/1',
    url: 'https://second.example/@alice/1',
    actorId: 'https://second.example/users/alice',
    actor: {
      id: 'https://second.example/users/alice',
      username: 'alice',
      domain: 'second.example',
      followersUrl: 'https://second.example/users/alice/followers',
      inboxUrl: 'https://second.example/users/alice/inbox',
      sharedInboxUrl: 'https://second.example/inbox',
      createdAt: 0
    },
    type: StatusType.enum.Note,
    isLocalActor: true,
    text: 'Hello @bob@my-server.social #fediverse.',
    summary: null,
    to: [],
    cc: [],
    tags: [],
    attachments: [],
    replies: [],
    edits: [],
    totalLikes: 0,
    isActorLiked: false,
    isActorAnnounced: false,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }) as StatusNote

describe('getStatusWireContent', () => {
  beforeEach(() => {
    mockGetConfig.mockReturnValue({
      host: 'primary.example',
      trustedHosts: ['second.example']
    } as ReturnType<typeof getConfig>)
  })

  it('uses the local author served domain for hashtag and mention links and matches tag hrefs', () => {
    const note = makeNote()
    const content = getStatusWireContent(note)
    const tags = getHashtags(note.text, 'https://second.example')

    expect(content).toContain(
      '<a href="https://second.example/tags/fediverse" class="hashtag" rel="tag">#<span>fediverse</span></a>.'
    )
    expect(content).toContain(
      'href="https://second.example/@bob@my-server.social"'
    )
    expect(content).not.toContain('primary.example')
    expect(content).toContain(`href="${tags[0].value}"`)
  })

  it('derives the served domain from actorId when actor profile is absent', () => {
    const note = makeNote({ actor: null })
    const content = getStatusWireContent(note)

    expect(content).toContain('href="https://second.example/tags/fediverse"')
  })

  it('absolutizes legacy stored relative /tags/ links when an old local status is federated again', () => {
    const legacyPoll = {
      ...makeNote(),
      type: StatusType.enum.Poll,
      text: '<p>Vote on <a href="/tags/legacy" class="hashtag" rel="tag">#<span>legacy</span></a></p>',
      choices: [],
      endAt: 1000
    } as unknown as StatusPoll

    const content = getStatusWireContent(legacyPoll)
    expect(content).toContain(
      '<a href="https://second.example/tags/legacy" class="hashtag" rel="tag">#<span>legacy</span></a>'
    )
    expect(content).not.toContain('href="/tags/legacy"')
  })

  it('falls back to the primary host when a domain is not served by this instance', () => {
    const note = makeNote({
      actorId: 'https://unserved.example/users/alice',
      url: 'https://unserved.example/@alice/1',
      actor: {
        ...makeNote().actor!,
        domain: 'unserved.example'
      }
    })
    const content = getStatusWireContent(note)
    expect(content).toContain('href="https://primary.example/tags/fediverse"')
  })
})
