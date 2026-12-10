import { describe, expect, it } from 'vitest'

import { Attachment } from '@/lib/types/domain/attachment'
import {
  Status,
  StatusAnnounce,
  StatusLinkPreview,
  StatusNote,
  StatusPoll,
  StatusType
} from '@/lib/types/domain/status'

import {
  reconcileStatusesMetadata,
  removeOriginalStatus,
  updateMatchingStatus,
  withBookmarkChange,
  withRefreshedStatusBody
} from './statusArray'

const now = new Date('2026-04-30T10:00:00.000Z').getTime()

const createNoteStatus = (
  id: string,
  overrides: Partial<StatusNote> = {}
): StatusNote => ({
  id,
  actorId: 'https://remote.example/users/actor',
  actor: null,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: false,
  createdAt: now,
  updatedAt: now,
  type: StatusType.enum.Note,
  url: id,
  text: `Content for ${id}`,
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  ...overrides
})

const createPollStatus = (
  id: string,
  overrides: Partial<StatusPoll> = {}
): StatusPoll => ({
  ...createNoteStatus(id),
  type: StatusType.enum.Poll,
  choices: [
    {
      statusId: id,
      title: 'Option 1',
      totalVotes: 0,
      createdAt: now,
      updatedAt: now
    },
    {
      statusId: id,
      title: 'Option 2',
      totalVotes: 0,
      createdAt: now,
      updatedAt: now
    }
  ],
  endAt: now + 86400000,
  pollType: 'oneOf',
  ...overrides
})

const createAnnounceStatus = (
  id: string,
  originalStatus: Status,
  overrides: Partial<StatusAnnounce> = {}
): StatusAnnounce => ({
  id,
  actorId: 'https://remote.example/users/booster',
  actor: null,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: false,
  createdAt: now + 1000,
  updatedAt: now + 1000,
  type: StatusType.enum.Announce,
  originalStatus,
  ...overrides
})

describe('updateMatchingStatus', () => {
  it('updates a direct Note match and preserves untouched row references', () => {
    const note1 = createNoteStatus('https://example.com/notes/1')
    const note2 = createNoteStatus('https://example.com/notes/2')
    const note3 = createNoteStatus('https://example.com/notes/3')
    const statuses: Status[] = [note1, note2, note3]

    const result = updateMatchingStatus(
      statuses,
      'https://example.com/notes/2',
      (target) => ({
        ...target,
        isActorLiked: true,
        totalLikes: target.totalLikes + 1
      })
    )

    expect(result).toHaveLength(3)
    expect(result[0]).toBe(note1)
    expect(result[2]).toBe(note3)
    expect(result[1]).not.toBe(note2)
    expect((result[1] as StatusNote).isActorLiked).toBe(true)
    expect((result[1] as StatusNote).totalLikes).toBe(1)
  })

  it('updates a direct Poll match', () => {
    const poll = createPollStatus('https://example.com/polls/1')
    const statuses: Status[] = [poll]

    const result = updateMatchingStatus(
      statuses,
      'https://example.com/polls/1',
      (target) => ({
        ...target,
        isActorBookmarked: true
      })
    )

    expect((result[0] as StatusPoll).isActorBookmarked).toBe(true)
    expect(result[0].id).toBe('https://example.com/polls/1')
  })

  it('updates a wrapped original in an Announce status while preserving wrapper metadata', () => {
    const original = createNoteStatus('https://example.com/notes/1')
    const boost = createAnnounceStatus(
      'https://example.com/boosts/1',
      original,
      {
        actorId: 'https://remote.example/users/booster-unique',
        createdAt: now + 5000,
        updatedAt: now + 6000
      }
    )
    const unrelated = createNoteStatus('https://example.com/notes/2')
    const statuses: Status[] = [boost, unrelated]

    const result = updateMatchingStatus(
      statuses,
      'https://example.com/notes/1',
      (target) => ({
        ...target,
        isActorLiked: true
      })
    )

    expect(result).toHaveLength(2)
    expect(result[1]).toBe(unrelated)

    const updatedBoost = result[0] as StatusAnnounce
    expect(updatedBoost.id).toBe('https://example.com/boosts/1')
    expect(updatedBoost.actorId).toBe(
      'https://remote.example/users/booster-unique'
    )
    expect(updatedBoost.createdAt).toBe(now + 5000)
    expect(updatedBoost.updatedAt).toBe(now + 6000)
    expect(updatedBoost.type).toBe(StatusType.enum.Announce)
    expect((updatedBoost.originalStatus as StatusNote).isActorLiked).toBe(true)
  })

  it('updates repeated representations of one original (direct note and multiple boosts)', () => {
    const original = createNoteStatus('https://example.com/notes/shared')
    const boost1 = createAnnounceStatus(
      'https://example.com/boosts/1',
      original
    )
    const boost2 = createAnnounceStatus(
      'https://example.com/boosts/2',
      original
    )
    const other = createNoteStatus('https://example.com/notes/other')
    const statuses: Status[] = [boost1, other, original, boost2]

    const result = updateMatchingStatus(
      statuses,
      'https://example.com/notes/shared',
      (target) => ({
        ...target,
        isActorBookmarked: true
      })
    )

    expect(result).toHaveLength(4)
    expect(result[1]).toBe(other)
    expect(
      ((result[0] as StatusAnnounce).originalStatus as StatusNote)
        .isActorBookmarked
    ).toBe(true)
    expect((result[2] as StatusNote).isActorBookmarked).toBe(true)
    expect(
      ((result[3] as StatusAnnounce).originalStatus as StatusNote)
        .isActorBookmarked
    ).toBe(true)
  })

  it('returns untouched array reference when no status matches', () => {
    const note = createNoteStatus('https://example.com/notes/1')
    const boost = createAnnounceStatus(
      'https://example.com/boosts/1',
      createNoteStatus('https://example.com/notes/2')
    )
    const statuses: Status[] = [note, boost]

    const result = updateMatchingStatus(
      statuses,
      'https://example.com/notes/nonexistent',
      (target) => ({ ...target, isActorLiked: true })
    )

    expect(result).toBe(statuses)
  })

  it('preserves input immutability when input array and statuses are frozen', () => {
    const original = Object.freeze(
      createNoteStatus('https://example.com/notes/1')
    )
    const boost = Object.freeze(
      createAnnounceStatus('https://example.com/boosts/1', original)
    )
    const statuses = Object.freeze([boost, original]) as unknown as Status[]

    expect(() => {
      const result = updateMatchingStatus(
        statuses,
        'https://example.com/notes/1',
        (target) => ({ ...target, isActorLiked: true })
      )
      expect(result).toHaveLength(2)
      expect(
        ((result[0] as StatusAnnounce).originalStatus as StatusNote)
          .isActorLiked
      ).toBe(true)
      expect((result[1] as StatusNote).isActorLiked).toBe(true)
    }).not.toThrow()
  })
})

describe('removeOriginalStatus', () => {
  it('removes a direct Note by status id string', () => {
    const note1 = createNoteStatus('https://example.com/notes/1')
    const note2 = createNoteStatus('https://example.com/notes/2')
    const statuses: Status[] = [note1, note2]

    const result = removeOriginalStatus(statuses, 'https://example.com/notes/1')

    expect(result).toHaveLength(1)
    expect(result[0]).toBe(note2)
  })

  it('removes a direct Note by object with id property', () => {
    const note1 = createNoteStatus('https://example.com/notes/1')
    const note2 = createNoteStatus('https://example.com/notes/2')
    const statuses: Status[] = [note1, note2]

    const result = removeOriginalStatus(statuses, note1)

    expect(result).toHaveLength(1)
    expect(result[0]).toBe(note2)
  })

  it('removes a wrapped Announce status when deleting by original status identity', () => {
    const original = createNoteStatus('https://example.com/notes/target')
    const boost = createAnnounceStatus('https://example.com/boosts/1', original)
    const other = createNoteStatus('https://example.com/notes/other')
    const statuses: Status[] = [boost, other]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/notes/target'
    )

    expect(result).toHaveLength(1)
    expect(result[0]).toBe(other)
  })

  it('removes a nested Announce status when deleting by root original identity', () => {
    const original = createNoteStatus('https://example.com/notes/target')
    const innerBoost = createAnnounceStatus(
      'https://example.com/boosts/inner',
      original
    )
    const outerBoost = createAnnounceStatus(
      'https://example.com/boosts/outer',
      innerBoost
    )
    const other = createNoteStatus('https://example.com/notes/other')
    const statuses: Status[] = [outerBoost, other]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/notes/target'
    )

    expect(result).toEqual([other])
    expect(result[0]).toBe(other)
  })

  it('removes an outer Announce status when deleting by its immediate wrapper identity', () => {
    const original = createNoteStatus('https://example.com/notes/target')
    const innerBoost = createAnnounceStatus(
      'https://example.com/boosts/inner',
      original
    )
    const outerBoost = createAnnounceStatus(
      'https://example.com/boosts/outer',
      innerBoost
    )
    const other = createNoteStatus('https://example.com/notes/other')
    const statuses: Status[] = [outerBoost, other]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/boosts/inner'
    )

    expect(result).toEqual([other])
    expect(result[0]).toBe(other)
  })

  it('removes repeated representations of one original (direct post and multiple boosts)', () => {
    const original = createNoteStatus('https://example.com/notes/target')
    const boost1 = createAnnounceStatus(
      'https://example.com/boosts/1',
      original
    )
    const boost2 = createAnnounceStatus(
      'https://example.com/boosts/2',
      original
    )
    const remaining1 = createNoteStatus('https://example.com/notes/rem-1')
    const remaining2 = createNoteStatus('https://example.com/notes/rem-2')
    const statuses: Status[] = [
      remaining1,
      boost1,
      original,
      remaining2,
      boost2
    ]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/notes/target'
    )

    expect(result).toEqual([remaining1, remaining2])
    expect(result[0]).toBe(remaining1)
    expect(result[1]).toBe(remaining2)
  })

  it('removes an Announce status directly by its own boost id', () => {
    const original = createNoteStatus('https://example.com/notes/target')
    const boost = createAnnounceStatus('https://example.com/boosts/1', original)
    const statuses: Status[] = [boost, original]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/boosts/1'
    )

    expect(result).toHaveLength(1)
    expect(result[0]).toBe(original)
  })

  it('returns untouched array reference when no status matches', () => {
    const note = createNoteStatus('https://example.com/notes/1')
    const statuses: Status[] = [note]

    const result = removeOriginalStatus(
      statuses,
      'https://example.com/notes/nonexistent'
    )

    expect(result).toBe(statuses)
  })

  it('preserves input immutability when input array is frozen', () => {
    const note1 = Object.freeze(createNoteStatus('https://example.com/notes/1'))
    const note2 = Object.freeze(createNoteStatus('https://example.com/notes/2'))
    const statuses = Object.freeze([note1, note2]) as unknown as Status[]

    expect(() => {
      const result = removeOriginalStatus(
        statuses,
        'https://example.com/notes/1'
      )
      expect(result).toEqual([note2])
    }).not.toThrow()
  })
})

describe('reconcileStatusesMetadata', () => {
  const createAttachment = (
    id: string,
    overrides: Partial<Attachment> = {}
  ): Attachment => ({
    id,
    actorId: 'https://remote.example/users/actor',
    statusId: 'https://remote.example/statuses/1',
    type: 'Document',
    mediaType: 'video/mp4',
    url: `https://remote.example/media/${id}.mp4`,
    name: 'Test media',
    createdAt: now,
    updatedAt: now,
    ...overrides
  })

  it('updates unclassified video attachments on direct Note statuses', () => {
    const att1 = createAttachment('att-1', { playbackType: undefined })
    const note1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [att1]
    })
    const note2 = createNoteStatus('https://example.com/notes/2')
    const current = [note1, note2]

    const incomingAtt1 = createAttachment('att-1', {
      playbackType: 'gifv',
      thumbnailUrl: 'https://remote.example/media/att-1-thumb.jpg'
    })
    const incomingNote1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [incomingAtt1]
    })

    const reconciled = reconcileStatusesMetadata(current, [incomingNote1])

    expect(reconciled).toHaveLength(2)
    expect(reconciled[1]).toBe(note2)
    expect(reconciled[0]).not.toBe(note1)

    const updatedNote = reconciled[0] as StatusNote
    expect(updatedNote.attachments[0].playbackType).toBe('gifv')
    expect(updatedNote.attachments[0].thumbnailUrl).toBe(
      'https://remote.example/media/att-1-thumb.jpg'
    )
  })

  it('updates unclassified video attachments inside Announce wrappers', () => {
    const att = createAttachment('att-boost', { playbackType: undefined })
    const original = createNoteStatus('https://example.com/notes/orig', {
      attachments: [att]
    })
    const boost = createAnnounceStatus('https://example.com/boosts/1', original)
    const current = [boost]

    const incomingAtt = createAttachment('att-boost', {
      playbackType: 'gifv',
      thumbnailUrl: 'https://remote.example/media/boost-thumb.jpg'
    })
    const incomingOriginal = createNoteStatus(
      'https://example.com/notes/orig',
      {
        attachments: [incomingAtt]
      }
    )
    const incomingBoost = createAnnounceStatus(
      'https://example.com/boosts/incoming',
      incomingOriginal
    )

    const reconciled = reconcileStatusesMetadata(current, [incomingBoost])

    expect(reconciled).toHaveLength(1)
    const updatedBoost = reconciled[0] as StatusAnnounce
    const updatedOriginal = updatedBoost.originalStatus as StatusNote
    expect(updatedOriginal.attachments[0].playbackType).toBe('gifv')
    expect(updatedOriginal.attachments[0].thumbnailUrl).toBe(
      'https://remote.example/media/boost-thumb.jpg'
    )
  })

  it('preserves appended pages and user interaction states', () => {
    const att1 = createAttachment('att-1')
    const note1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [att1],
      isActorLiked: true,
      totalLikes: 42,
      isActorBookmarked: true,
      reactions: [
        { name: '❤️', count: 5, me: true, url: null, static_url: null }
      ]
    })
    const appendedNote2 = createNoteStatus('https://example.com/notes/page2')
    const appendedNote3 = createNoteStatus('https://example.com/notes/page3')
    const current = [note1, appendedNote2, appendedNote3]

    const incomingAtt1 = createAttachment('att-1', {
      playbackType: 'gifv'
    })
    const incomingNote1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [incomingAtt1]
    })

    const reconciled = reconcileStatusesMetadata(current, [incomingNote1])

    expect(reconciled).toHaveLength(3)
    expect(reconciled[1]).toBe(appendedNote2)
    expect(reconciled[2]).toBe(appendedNote3)

    const updatedNote1 = reconciled[0] as StatusNote
    expect(updatedNote1.isActorLiked).toBe(true)
    expect(updatedNote1.totalLikes).toBe(42)
    expect(updatedNote1.isActorBookmarked).toBe(true)
    expect(updatedNote1.reactions).toEqual([
      { name: '❤️', count: 5, me: true, url: null, static_url: null }
    ])
    expect(updatedNote1.attachments[0].playbackType).toBe('gifv')
  })

  it('returns untouched array reference when incoming statuses have no new metadata', () => {
    const att1 = createAttachment('att-1', { playbackType: 'gifv' })
    const note1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [att1]
    })
    const current = [note1]

    const incomingAtt1 = createAttachment('att-1', { playbackType: 'gifv' })
    const incomingNote1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [incomingAtt1]
    })

    const reconciled = reconcileStatusesMetadata(current, [incomingNote1])

    expect(reconciled).toBe(current)
  })

  it('does not overwrite already classified gifv with unknown', () => {
    const att1 = createAttachment('att-1', { playbackType: 'gifv' })
    const note1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [att1]
    })
    const current = [note1]

    const incomingAtt1 = createAttachment('att-1', { playbackType: 'unknown' })
    const incomingNote1 = createNoteStatus('https://example.com/notes/1', {
      attachments: [incomingAtt1]
    })

    const reconciled = reconcileStatusesMetadata(current, [incomingNote1])

    expect(reconciled).toBe(current)
    expect((reconciled[0] as StatusNote).attachments[0].playbackType).toBe(
      'gifv'
    )
  })

  describe('linkPreview metadata reconciliation', () => {
    const samplePreview: StatusLinkPreview = {
      url: 'https://example.com/article',
      title: 'Resolved Article',
      description: 'Description',
      type: 'link',
      siteName: 'Example',
      authorName: null,
      authorUrl: null,
      imageUrl: 'https://example.com/hero.jpg',
      imageWidth: 1200,
      imageHeight: 630,
      publishedAt: null
    }

    it('fills missing linkPreview on a note and Announce.originalStatus when text and revision match', () => {
      const noteId = 'https://example.com/notes/link-1'
      const text = 'Check https://example.com/article'
      const currentNote = createNoteStatus(noteId, { text, updatedAt: now })
      const announce: StatusAnnounce = {
        id: 'https://example.com/announces/1',
        actorId: 'https://example.com/users/booster',
        actor: null,
        to: [],
        cc: [],
        edits: [],
        isLocalActor: false,
        createdAt: now,
        updatedAt: now,
        type: StatusType.enum.Announce,
        originalStatus: createNoteStatus(noteId, { text, updatedAt: now })
      }

      const incoming = createNoteStatus(noteId, {
        text,
        updatedAt: now,
        linkPreview: samplePreview
      })

      const reconciled = reconcileStatusesMetadata(
        [currentNote, announce],
        [incoming]
      )

      expect((reconciled[0] as StatusNote).linkPreview).toEqual(samplePreview)
      expect(
        ((reconciled[1] as StatusAnnounce).originalStatus as StatusNote)
          .linkPreview
      ).toEqual(samplePreview)
    })

    it('keeps existing linkPreview and refuses stale cached previews when text changed or older', () => {
      const id = 'https://example.com/notes/edited'
      const editedFresh = createNoteStatus(id, {
        text: 'Links removed after edit',
        updatedAt: now + 5_000
      })
      const cachedOldWithPreview = createNoteStatus(id, {
        text: 'Old text https://example.com/article',
        updatedAt: now,
        linkPreview: samplePreview
      })
      const sameTimeMismatchText = createNoteStatus(id, {
        text: 'Different https://example.com/other',
        updatedAt: now + 5_000,
        linkPreview: samplePreview
      })
      const sameTextOlderRevision = createNoteStatus(id, {
        text: 'Links removed after edit',
        updatedAt: now,
        linkPreview: samplePreview
      })

      const current = [editedFresh]

      expect(reconcileStatusesMetadata(current, [cachedOldWithPreview])).toBe(
        current
      )
      expect(reconcileStatusesMetadata(current, [sameTimeMismatchText])).toBe(
        current
      )
      expect(reconcileStatusesMetadata(current, [sameTextOlderRevision])).toBe(
        current
      )

      // Already-populated linkPreview is preserved without cloning
      const alreadyHasCard = createNoteStatus(id, {
        text: 'Old text https://example.com/article',
        updatedAt: now,
        linkPreview: samplePreview
      })
      const withCardList = [alreadyHasCard]
      expect(
        reconcileStatusesMetadata(withCardList, [cachedOldWithPreview])
      ).toBe(withCardList)
    })
  })
})

describe('withBookmarkChange', () => {
  const filed = createNoteStatus('https://remote.example/statuses/filed', {
    isActorBookmarked: true,
    bookmarkFolderId: 'folder-a'
  })

  it('sets the folder a filing names, null included', () => {
    const unbookmarked = createNoteStatus('https://remote.example/statuses/new')
    expect(withBookmarkChange(unbookmarked, true, 'folder-b')).toMatchObject({
      isActorBookmarked: true,
      bookmarkFolderId: 'folder-b'
    })
    expect(withBookmarkChange(filed, true, null)).toMatchObject({
      isActorBookmarked: true,
      bookmarkFolderId: null
    })
  })

  it('keeps the folder on a plain bookmark and drops it on unbookmark', () => {
    expect(withBookmarkChange(filed, true)).toMatchObject({
      bookmarkFolderId: 'folder-a'
    })
    expect(withBookmarkChange(filed, false)).toMatchObject({
      isActorBookmarked: false,
      bookmarkFolderId: null
    })
  })
})

describe('withRefreshedStatusBody', () => {
  it('takes the refreshed body and keeps the feed copy interaction state', () => {
    const current = createNoteStatus('status-1', {
      text: 'Generating route map…',
      isActorLiked: true,
      isActorBookmarked: true,
      bookmarkFolderId: 'folder-a',
      totalLikes: 7,
      totalShares: 2,
      reactions: [
        { name: '🔥', count: 3, me: true, url: null, static_url: null }
      ]
    })
    const refreshed = createNoteStatus('status-1', {
      text: 'Morning run',
      sanitizedHtml: '<p>Morning run</p>',
      summary: 'Run',
      attachments: [
        {
          id: 'map-1',
          actorId: current.actorId,
          statusId: 'status-1',
          type: 'Document',
          mediaType: 'image/png',
          url: 'https://llun.test/map.png',
          name: 'Route map',
          createdAt: now,
          updatedAt: now
        }
      ],
      fitness: {
        id: 'fitness-1',
        statusId: 'status-1',
        title: 'Morning run',
        processingStatus: 'completed',
        hasMapData: true
      } as unknown as StatusNote['fitness'],
      updatedAt: now + 1_000
    })

    const merged = withRefreshedStatusBody(current, refreshed)

    expect(merged).toMatchObject({
      text: 'Morning run',
      sanitizedHtml: '<p>Morning run</p>',
      summary: 'Run',
      updatedAt: now + 1_000,
      isActorLiked: true,
      isActorBookmarked: true,
      bookmarkFolderId: 'folder-a',
      totalLikes: 7,
      totalShares: 2,
      reactions: [
        { name: '🔥', count: 3, me: true, url: null, static_url: null }
      ]
    })
    const mergedNote = merged as StatusNote
    expect(mergedNote.attachments).toBe(refreshed.attachments)
    expect(mergedNote.fitness).toBe(refreshed.fitness)
  })

  it('leaves a boost wrapper alone', () => {
    const original = createNoteStatus('status-1')
    const announce: Status = {
      ...createNoteStatus('announce-1'),
      type: StatusType.enum.Announce,
      originalStatus: original
    } as StatusAnnounce

    expect(
      withRefreshedStatusBody(announce, createNoteStatus('status-1'))
    ).toBe(announce)
  })

  it('ignores a refreshed copy older than the feed copy', () => {
    const current = createNoteStatus('status-1', {
      text: 'Edited after the re-read',
      updatedAt: now + 2_000
    })
    const refreshed = createNoteStatus('status-1', {
      text: 'Stale body',
      updatedAt: now + 1_000
    })

    expect(withRefreshedStatusBody(current, refreshed)).toBe(current)
  })

  it('takes a refreshed copy with the same or a newer updatedAt', () => {
    const current = createNoteStatus('status-1', {
      text: 'Generating route map…',
      updatedAt: now
    })
    const sameTime = createNoteStatus('status-1', {
      text: 'Same time body',
      updatedAt: now
    })
    const newer = createNoteStatus('status-1', {
      text: 'Newer body',
      updatedAt: now + 1_000
    })

    expect(withRefreshedStatusBody(current, sameTime)).toMatchObject({
      text: 'Same time body'
    })
    expect(withRefreshedStatusBody(current, newer)).toMatchObject({
      text: 'Newer body'
    })
  })
})
