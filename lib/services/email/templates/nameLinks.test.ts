import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile } from '@/lib/types/domain/actor'
import { EditableStatus, StatusType } from '@/lib/types/domain/status'

import { buildFollowEmail } from './follow'
import { buildFollowRequestEmail } from './followRequest'
import { buildLikeEmail } from './like'
import { buildMentionEmail } from './mention'
import { buildBoostEmail } from './reblog'
import { buildReplyEmail } from './reply'

// Every notification links the people it names to their profile on the
// recipient's server: the acting person in the headline, the quoted author
// in the quote. Each person here is distinct, so a template that links the
// wrong one fails.
const BASE_URL = 'https://test.llun.dev'

const person = (username: string, name: string): ActorProfile => ({
  id: `https://remote.example.com/users/${username}`,
  username,
  domain: 'remote.example.com',
  name,
  followersUrl: '',
  inboxUrl: '',
  sharedInboxUrl: '',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1000
})

const recipient = person('anna', 'Anna Reader')
const actor = person('ben', 'Ben Actor')
const author = person('cleo', 'Cleo Author')

const status = (statusActor?: ActorProfile): EditableStatus =>
  ({
    id: `${BASE_URL}/statuses/1`,
    url: `${BASE_URL}/statuses/1`,
    actorId: statusActor?.id ?? '',
    actor: statusActor,
    isLocalActor: false,
    type: StatusType.enum.Note,
    text: 'Hello',
    summary: '',
    to: [],
    cc: [],
    tags: [],
    attachments: [],
    replies: [],
    createdAt: 1000
  }) as unknown as EditableStatus

const profileUrl = (who: ActorProfile) =>
  `${BASE_URL}/@${who.username}@${who.domain}`

// The headline name keeps the headline colour; the quoted name keeps the
// quote's display-name colour.
const headlineLink = (who: ActorProfile, shortName: string) =>
  `<a href="${profileUrl(who)}" style="color:#0a0a0a;font-weight:inherit;text-decoration:none;">${shortName}</a>`
const quoteLink = (who: ActorProfile) =>
  `<a href="${profileUrl(who)}" style="color:#191919;font-weight:inherit;text-decoration:none;">${who.name}</a>`

interface Case {
  description: string
  email: RenderedEmail
  quoted: ActorProfile
}

const cases: Case[] = [
  {
    description: 'follow',
    email: buildFollowEmail({ recipient, actor }),
    quoted: actor
  },
  {
    description: 'follow request',
    email: buildFollowRequestEmail({ recipient, actor }),
    quoted: actor
  },
  {
    description: 'like',
    email: buildLikeEmail({ recipient, actor, status: status(author) }),
    quoted: author
  },
  {
    description: 'like of a post with no actor',
    email: buildLikeEmail({ recipient, actor, status: status() }),
    quoted: recipient
  },
  {
    description: 'boost',
    email: buildBoostEmail({ recipient, actor, status: status(author) }),
    quoted: author
  },
  {
    description: 'boost of a post with no actor',
    email: buildBoostEmail({ recipient, actor, status: status() }),
    quoted: recipient
  },
  {
    description: 'mention',
    email: buildMentionEmail({ recipient, actor, status: status(author) }),
    quoted: author
  },
  {
    description: 'mention in a post with no actor',
    email: buildMentionEmail({ recipient, actor, status: status() }),
    quoted: actor
  },
  {
    description: 'reply',
    email: buildReplyEmail({ recipient, actor, status: status(author) }),
    quoted: author
  },
  {
    description: 'reply with no actor',
    email: buildReplyEmail({ recipient, actor, status: status() }),
    quoted: actor
  }
]

describe('notification name links', () => {
  it.each(cases)(
    '$description links the actor in the headline',
    ({ email }) => {
      expect(email.html).toContain(headlineLink(actor, 'Ben'))
    }
  )

  it.each(cases)(
    '$description links the quoted author to their own profile',
    ({ email, quoted }) => {
      expect(email.html).toContain(quoteLink(quoted))
    }
  )
})
