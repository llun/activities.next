import type { StatusEmbed } from '@/lib/services/embed/statusEmbed'

import Page from './page'

const mockNotFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
vi.mock('next/navigation', () => ({
  notFound: () => mockNotFound()
}))

const mockDb = {}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))

const mockLoadStatusEmbed = vi.fn()
vi.mock('@/lib/services/embed/statusEmbed', () => ({
  loadStatusEmbed: (params: unknown) => mockLoadStatusEmbed(params)
}))
vi.mock('./StatusEmbedCard', () => ({
  StatusEmbedCard: () => null
}))

const render = (actor = '%40test1', status = 'status-1') =>
  Page({ params: Promise.resolve({ actor, status }) } as never)

describe('status embed page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('answers 404 for a post the loader refuses', async () => {
    // loadStatusEmbed is null for a followers-only, direct, deleted or remote
    // post and for a suspended, disabled, unconfirmed, deleting or moved
    // author (covered in lib/services/embed/statusEmbed.test.ts).
    mockLoadStatusEmbed.mockResolvedValue(null)

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockLoadStatusEmbed).toHaveBeenCalledWith({
      database: mockDb,
      actorParam: '%40test1',
      statusParam: 'status-1'
    })
  })

  it('renders the card for a post the loader returns', async () => {
    const embed = { status: {}, counts: {} } as unknown as StatusEmbed
    mockLoadStatusEmbed.mockResolvedValue(embed)

    const element = (await render()) as { props: { embed: StatusEmbed } }

    expect(mockNotFound).not.toHaveBeenCalled()
    expect(element.props.embed).toBe(embed)
  })
})
