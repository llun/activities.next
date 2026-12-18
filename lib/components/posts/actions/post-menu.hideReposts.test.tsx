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

import { getRelationship, updateFollowPreferences } from '@/lib/client'
import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { PostMenu } from './post-menu'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh })
}))

vi.mock('@/lib/client', () => ({
  getRelationship: vi.fn(),
  getStatusById: vi.fn().mockResolvedValue(null),
  updateFollowPreferences: vi.fn(),
  getTranslationCapability: vi.fn().mockResolvedValue({ enabled: false }),
  getTranslationLanguages: vi.fn().mockResolvedValue({})
}))

const currentTime = new Date('2026-12-01T10:00:00.000Z').getTime()
const authorId = 'https://remote.example/users/jasmine'
const reposterId = 'https://llun.test/users/mira'

const author: ActorProfile = {
  id: authorId,
  username: 'jasmine',
  domain: 'remote.example',
  name: 'Jasmine',
  followersUrl: `${authorId}/followers`,
  inboxUrl: `${authorId}/inbox`,
  sharedInboxUrl: 'https://remote.example/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: currentTime
}

const status: StatusNote = {
  id: `${authorId}/statuses/post-9`,
  actorId: authorId,
  actor: author,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: false,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: 'https://remote.example/@jasmine/post-9',
  text: 'Someone else post',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
}

const relationship = (
  overrides: Partial<MastodonRelationship> = {}
): MastodonRelationship => ({
  id: 'id',
  following: false,
  showing_reblogs: true,
  notifying: false,
  languages: null,
  followed_by: false,
  blocking: false,
  blocked_by: false,
  muting: false,
  muting_notifications: false,
  muting_expires_at: null,
  requested: false,
  requested_by: false,
  domain_blocking: false,
  endorsed: false,
  note: '',
  ...overrides
})

// The author's relationship, then the reposter's, by the id asked for.
const relationships = (reposter: MastodonRelationship) =>
  vi
    .mocked(getRelationship)
    .mockImplementation(async ({ targetActorId }) =>
      targetActorId === reposterId ? reposter : relationship()
    )

const openMenu = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), {
    key: 'ArrowDown'
  })
  return screen.findByRole('menu')
}

const renderMenu = () =>
  render(
    <PostMenu
      status={status}
      isOwner={false}
      canEdit={false}
      repostedBy={{ actorId: reposterId, name: 'Mira Okafor' }}
    />
  )

describe('PostMenu Hide reposts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('offers to hide the reposts of a followed reposter, between Mute and Block', async () => {
    relationships(relationship({ following: true }))
    renderMenu()
    const menu = await openMenu()
    const item = await within(menu).findByRole('menuitem', {
      name: 'Hide reposts from Mira Okafor'
    })
    const names = within(menu)
      .getAllByRole('menuitem')
      .map((element) => element.textContent)
    const at = names.indexOf(item.textContent)
    expect(names[at - 1]).toBe('Mute Jasmine')
    expect(names[at + 1]).toBe('Block Jasmine')
  })

  it('hides them through the follow and refreshes Home', async () => {
    relationships(relationship({ following: true }))
    vi.mocked(updateFollowPreferences).mockResolvedValue(
      relationship({ following: true, showing_reblogs: false })
    )
    renderMenu()
    const menu = await openMenu()
    fireEvent.click(
      await within(menu).findByRole('menuitem', {
        name: 'Hide reposts from Mira Okafor'
      })
    )
    await waitFor(() =>
      expect(updateFollowPreferences).toHaveBeenCalledWith({
        targetActorId: reposterId,
        reblogs: false
      })
    )
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    const reopened = await openMenu()
    expect(
      await within(reopened).findByRole('menuitem', {
        name: 'Show reposts from Mira Okafor'
      })
    ).toBeInTheDocument()
  })

  it('offers nothing for a reposter the viewer does not follow', async () => {
    relationships(relationship({ following: false }))
    renderMenu()
    const menu = await openMenu()
    await waitFor(() =>
      expect(getRelationship).toHaveBeenCalledWith({
        targetActorId: reposterId
      })
    )
    expect(
      within(menu).queryByRole('menuitem', { name: /reposts from/ })
    ).not.toBeInTheDocument()
  })

  it('reads no reposter without a repost', async () => {
    vi.mocked(getRelationship).mockResolvedValue(relationship())
    render(<PostMenu status={status} isOwner={false} canEdit={false} />)
    await openMenu()
    await waitFor(() => expect(getRelationship).toHaveBeenCalledTimes(1))
    expect(getRelationship).toHaveBeenCalledWith({ targetActorId: authorId })
  })
})
