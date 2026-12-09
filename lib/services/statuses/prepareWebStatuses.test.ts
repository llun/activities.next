import { describe, expect, it } from 'vitest'

import {
  prepareStatusForWeb,
  prepareStatusesForWeb
} from '@/lib/services/statuses/prepareWebStatuses'
import {
  StatusAnnounce,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'

const makeNote = (overrides: Partial<StatusNote> = {}): StatusNote =>
  ({
    id: 'https://llun.test/users/alice/statuses/1',
    url: 'https://llun.test/users/alice/statuses/1',
    actorId: 'https://llun.test/users/alice',
    actor: {
      id: 'https://llun.test/users/alice',
      username: 'alice',
      domain: 'llun.test',
      followersUrl: 'https://llun.test/users/alice/followers',
      inboxUrl: 'https://llun.test/users/alice/inbox',
      sharedInboxUrl: 'https://llun.test/inbox',
      createdAt: 1
    },
    type: StatusType.enum.Note,
    text: 'Hello **world** <script>alert(1)</script>',
    summary: null,
    sensitive: false,
    reply: '',
    to: ['https://www.w3.org/ns/activitystreams#Public'],
    cc: [],
    edits: [],
    tags: [],
    attachments: [],
    replies: [],
    totalLikes: 0,
    isActorLiked: false,
    isActorAnnounced: false,
    isLocalActor: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }) as StatusNote

describe('prepareWebStatuses', () => {
  it('populates sanitizedHtml on a Note and strips unsafe HTML', () => {
    const note = makeNote()
    const prepared = prepareStatusForWeb(note, 'llun.test')

    expect(prepared.sanitizedHtml).toContain('<strong>world</strong>')
    expect(prepared.sanitizedHtml).not.toContain('<script>')
    // Does not mutate input
    expect(note.sanitizedHtml).toBeUndefined()
  })

  it('preserves existing sanitizedHtml without recomputing', () => {
    const note = makeNote({ sanitizedHtml: '<p>already sanitized</p>' })
    const prepared = prepareStatusForWeb(note, 'llun.test')

    expect(prepared.sanitizedHtml).toBe('<p>already sanitized</p>')
  })

  it('populates sanitizedHtml on edits and handles unavailable/blank edits', () => {
    const note = makeNote({
      edits: [
        {
          text: 'Earlier **version**',
          textAvailable: true,
          summary: null,
          createdAt: 1
        },
        {
          text: 'Hidden text',
          textAvailable: false,
          summary: null,
          createdAt: 2
        },
        {
          text: '   ',
          textAvailable: true,
          summary: null,
          createdAt: 3
        }
      ]
    })

    const prepared = prepareStatusForWeb(note, 'llun.test')
    expect(prepared.edits[0].sanitizedHtml).toContain(
      '<strong>version</strong>'
    )
    expect(prepared.edits[1].sanitizedHtml).toBe('')
    expect(prepared.edits[2].sanitizedHtml).toBe('')
  })

  it('recursively prepares Announce originalStatus, Poll, and nested replies', () => {
    const reply = makeNote({
      id: 'https://llun.test/users/alice/statuses/2',
      text: 'Nested *reply*'
    })
    const poll = {
      ...makeNote({
        id: 'https://llun.test/users/alice/statuses/3',
        text: 'Pick **one**',
        replies: [reply]
      }),
      type: StatusType.enum.Poll,
      choices: [],
      endAt: 100
    } as unknown as StatusPoll
    const announce = {
      id: 'https://llun.test/users/bob/statuses/announce-1',
      actorId: 'https://llun.test/users/bob',
      actor: null,
      type: StatusType.enum.Announce,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      edits: [],
      originalStatus: poll,
      createdAt: 2,
      updatedAt: 2
    } as unknown as StatusAnnounce

    const [prepared] = prepareStatusesForWeb([announce], 'llun.test')
    expect(prepared.originalStatus.type).toBe(StatusType.enum.Poll)
    if (prepared.originalStatus.type === StatusType.enum.Poll) {
      expect(prepared.originalStatus.sanitizedHtml).toContain(
        '<strong>one</strong>'
      )
      const firstReply = prepared.originalStatus.replies[0]
      expect(firstReply.type).toBe(StatusType.enum.Note)
      if (firstReply.type === StatusType.enum.Note) {
        expect(firstReply.sanitizedHtml).toContain('<em>reply</em>')
      }
    }
  })
})
