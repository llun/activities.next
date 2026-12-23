import { redirect } from 'next/navigation'

import { FitnessFileManagement } from '@/lib/components/settings/FitnessFileManagement'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/components/settings/FitnessFileManagement', () => ({
  FitnessFileManagement: vi.fn(() => null)
}))

vi.mock('@/lib/components/settings/FitnessImport', () => ({
  FitnessImport: vi.fn(() => null)
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn()
}))

describe('fitness/files page, signed out', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue({} as never)
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    vi.mocked(getActorFromSession).mockResolvedValue(null)
  })

  it('redirects to sign-in', async () => {
    await Page({ searchParams: Promise.resolve({}) })

    expect(redirect).toHaveBeenCalledWith('/auth/signin')
  })

  // A batch share whose session expired: the staged files stay on the device,
  // and sign-in brings the reader back to them.
  it('keeps a staged share in redirectBack', async () => {
    await Page({ searchParams: Promise.resolve({ share: 'share-1' }) })

    expect(redirect).toHaveBeenCalledWith(
      `/auth/signin?redirectBack=${encodeURIComponent('/fitness/files?share=share-1')}`
    )
  })

  it('encodes the share id inside redirectBack', async () => {
    await Page({ searchParams: Promise.resolve({ share: 'a&b=c' }) })

    expect(redirect).toHaveBeenCalledWith(
      `/auth/signin?redirectBack=${encodeURIComponent(`/fitness/files?share=${encodeURIComponent('a&b=c')}`)}`
    )
  })
})

vi.mock('@/lib/types/domain/actor', () => ({
  getActorProfile: vi.fn((actor: unknown) => actor)
}))

vi.mock('@/lib/types/domain/actorHelpers', () => ({
  getMention: vi.fn(() => '@me@example.com')
}))

vi.mock('@/lib/services/medias/quota', () => ({
  getQuotaLimit: vi.fn(() => 10485760)
}))

const findProps = (node: unknown, type: unknown): Record<string, unknown> => {
  if (!node || typeof node !== 'object') return {}
  const element = node as { type?: unknown; props?: Record<string, unknown> }
  if (element.type === type) return element.props ?? {}
  const children = element.props?.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findProps(child, type)
    if (Object.keys(found).length > 0) return found
  }
  return {}
}

describe('fitness/files page, signed in', () => {
  const me = 'https://example.com/users/me'
  const other = 'https://example.com/users/other'
  const old = Date.now() - 60 * 60 * 1000
  const unfinishedFile = (id: string, actorId: string) => ({
    id,
    actorId,
    statusId: `${actorId}/statuses/${id}`,
    fileName: `${id}.fit`,
    fileType: 'fit',
    mimeType: 'application/vnd.ant.fit',
    bytes: 1024,
    importBatchId: `batch-${id}`,
    importStatus: 'completed',
    processingStatus: 'failed',
    createdAt: old,
    updatedAt: old
  })
  const database = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getStorageUsageForAccount: vi.fn().mockResolvedValue(0),
    getFitnessStorageUsageForAccount: vi.fn().mockResolvedValue(0),
    getFitnessFilesWithStatusForAccount: vi
      .fn()
      .mockResolvedValue({ items: [], total: 0 }),
    getUnfinishedFitnessFiles: vi.fn().mockResolvedValue({
      items: [unfinishedFile('mine', me), unfinishedFile('theirs', other)],
      total: 2
    }),
    getRetriableFitnessImportBatchIds: vi.fn().mockResolvedValue([])
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue(database as never)
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { id: 'account-1' }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue({
      id: me,
      username: 'me',
      domain: 'example.com',
      account: { id: 'account-1' }
    } as never)
  })

  it('lists finished files apart from the unfinished ones, for the whole account', async () => {
    const element = await Page({ searchParams: Promise.resolve({}) })

    expect(database.getFitnessFilesWithStatusForAccount).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'account-1', finishedOnly: true })
    )
    expect(database.getUnfinishedFitnessFiles).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'account-1' })
    )
    const props = findProps(element, FitnessFileManagement)
    expect(props.unfinishedTotal).toBe(2)
    // A post's retry accepts only its author: another actor's file on the
    // account reruns its import batch instead.
    expect(
      (props.unfinishedFiles as Array<{ id: string; retry: unknown }>).map(
        ({ id, retry }) => ({ id, retry })
      )
    ).toEqual([
      {
        id: 'mine',
        retry: { kind: 'status', statusId: `${me}/statuses/mine` }
      },
      { id: 'theirs', retry: { kind: 'batch', batchId: 'batch-theirs' } }
    ])
  })
})
