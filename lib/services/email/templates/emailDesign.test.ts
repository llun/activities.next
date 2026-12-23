import { LAPSE_NOTICES } from '@/lib/database/domains/billing/types'
import { typeIcon } from '@/lib/services/email/layout/blocks'
import { type EmailIconType } from '@/lib/services/email/layout/typeIcons'
import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile } from '@/lib/types/domain/actor'
import { EditableStatus, StatusType } from '@/lib/types/domain/status'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'

import { buildAccountArchiveReadyEmail } from './accountArchiveReady'
import { buildActivityImportEmail } from './activityImport'
import { buildActorDeletedEmail } from './actorDeleted'
import { buildAdminReportEmail } from './adminReport'
import { buildBlueskyEditNotShownEmail } from './blueskyEditNotShown'
import { buildBlueskyRecoveryKeyNoticeEmail } from './blueskyRecoveryKeyNotice'
import { buildBlueskyReplyFailedEmail } from './blueskyReplyFailed'
import { buildChangeEmail } from './changeEmail'
import { buildEmailChangeNoticeEmail } from './emailChangeNotice'
import { buildFollowEmail } from './follow'
import { buildFollowRequestEmail } from './followRequest'
import { buildGearServiceDueEmail } from './gearServiceDue'
import { buildHeldPostEmail } from './heldPost'
import { buildLikeEmail } from './like'
import { buildMentionEmail } from './mention'
import { buildPlanLapsedEmail } from './planLapsed'
import { buildPollEndedEmail } from './poll'
import { buildBoostEmail } from './reblog'
import { buildReplyEmail } from './reply'
import { buildResetPasswordEmail } from './resetPassword'
import { buildNewPostEmail } from './status'
import { buildPostEditedEmail } from './update'
import { buildVerifyEmail } from './verifyEmail'

// Every string slot carries a hostile sentinel, so a template that forgets to
// escape one fails here rather than in someone's inbox.
const XSS = '"><script>alert(1)</script>'
// A real code is 43-char base64url; a short placeholder would not exercise the
// wrapping rules the layout applies to long links.
const CODE = 'Yk3nQ8xR2vL7pT1wZ0aB5cD9eF4gH6jK8mN2qS5tU7x'
const HOST = 'test.llun.dev'

const hostileActor: ActorProfile = {
  id: `javascript:alert(1)`,
  username: XSS,
  domain: XSS,
  name: XSS,
  followersUrl: '',
  inboxUrl: '',
  sharedInboxUrl: '',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1000
}

const hostileStatus = {
  id: XSS,
  // The nastiest input in the set: remote actors control this, and it is the
  // fallback getEmailStatusUrl returns when no local path can be derived.
  url: 'javascript:alert(1)',
  actorId: hostileActor.id,
  actor: hostileActor,
  isLocalActor: false,
  type: StatusType.enum.Note,
  text: `${XSS}<img src=x onerror=alert(1)>`,
  summary: '',
  to: [],
  cc: [],
  tags: [],
  attachments: [],
  replies: [],
  createdAt: 1000
} as unknown as EditableStatus

interface Case {
  description: string
  email: RenderedEmail
  /** Notices with nothing to do (actor deleted, email changed, recovery key) have no button. */
  buttons: number
  footer: 'notification' | 'account'
  /** The type tile a notification email leads with. */
  icon?: EmailIconType
}

const cases: Case[] = [
  {
    description: 'verify email',
    email: buildVerifyEmail({ recipientEmail: XSS, verificationCode: CODE }),
    buttons: 1,
    footer: 'account'
  },
  {
    description: 'change email',
    email: buildChangeEmail({ recipientEmail: XSS, emailChangeCode: CODE }),
    buttons: 1,
    footer: 'account'
  },
  {
    description: 'email change notice',
    email: buildEmailChangeNoticeEmail({
      recipientEmail: XSS,
      newEmail: XSS,
      contactEmail: XSS
    }),
    buttons: 0,
    footer: 'account'
  },
  {
    description: 'reset password',
    email: buildResetPasswordEmail({
      recipientEmail: XSS,
      passwordResetCode: CODE
    }),
    buttons: 1,
    footer: 'account'
  },
  {
    description: 'actor deleted',
    email: buildActorDeletedEmail({
      recipient: hostileActor,
      recipientEmail: XSS,
      contactEmail: XSS
    }),
    buttons: 0,
    footer: 'account'
  },
  {
    description: 'follow',
    icon: 'follow',
    email: buildFollowEmail({
      recipient: hostileActor,
      actor: hostileActor
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'follow request',
    icon: 'follow_request',
    email: buildFollowRequestEmail({
      recipient: hostileActor,
      actor: hostileActor
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'mention',
    icon: 'mention',
    email: buildMentionEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    // One, not zero: the hostile actor still yields a derivable local path, so
    // getEmailStatusUrl never reaches its status.url fallback. The refusal of a
    // javascript: url is covered separately below, with an actor-less status.
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'reply',
    icon: 'reply',
    email: buildReplyEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'like',
    icon: 'like',
    email: buildLikeEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'boost',
    icon: 'reblog',
    email: buildBoostEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'activity import',
    icon: 'activity_import',
    email: buildActivityImportEmail({
      recipient: hostileActor,
      status: hostileStatus,
      fitness: {
        id: 'f',
        actorId: 'a',
        path: 'p',
        fileName: XSS,
        fileType: 'fit',
        mimeType: 'x',
        bytes: 1,
        totalDistanceMeters: 8210,
        totalDurationSeconds: 2538,
        activityType: XSS,
        activityStartTime: 1_700_000_000_000,
        createdAt: 1,
        updatedAt: 1
      } as never,
      mapImageUrl: 'javascript:alert(1)'
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'gear service due',
    icon: 'gear_service_due',
    email: buildGearServiceDueEmail({
      recipient: hostileActor,
      gearId: XSS,
      gearName: XSS,
      componentName: XSS,
      totalDistanceMeters: 5_120_000,
      thresholdMeters: 5_000_000
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'bluesky reply failed',
    icon: 'bluesky_reply_failed',
    email: buildBlueskyReplyFailedEmail({
      recipient: hostileActor,
      reason: XSS,
      text: XSS
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'bluesky edit not shown',
    icon: 'bluesky_edit_not_shown',
    email: buildBlueskyEditNotShownEmail({
      recipient: hostileActor,
      reason: XSS,
      text: XSS,
      url: `https://bsky.app/profile/${XSS}/post/3k`
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'new post',
    icon: 'status',
    email: buildNewPostEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'poll ended',
    icon: 'poll',
    email: buildPollEndedEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: {
        ...hostileStatus,
        type: StatusType.enum.Poll,
        choices: [
          {
            statusId: XSS,
            title: XSS,
            totalVotes: 3,
            createdAt: 1,
            updatedAt: 1
          }
        ],
        endAt: 1,
        pollType: 'oneOf'
      } as never
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'post edited',
    icon: 'update',
    email: buildPostEditedEmail({
      recipient: hostileActor,
      actor: hostileActor,
      status: hostileStatus
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'admin report',
    icon: 'admin_report',
    email: buildAdminReportEmail({
      recipient: hostileActor,
      reporter: hostileActor,
      target: hostileActor,
      report: {
        id: XSS,
        category: 'spam',
        comment: XSS,
        statusIds: [XSS]
      },
      forwardedFrom: XSS
    }),
    buttons: 1,
    footer: 'notification'
  },
  {
    description: 'account archive ready',
    email: buildAccountArchiveReadyEmail({
      recipientEmail: XSS,
      archiveId: XSS,
      bytes: 12_345_678,
      expiresAt: 1_700_000_000_000
    }),
    buttons: 1,
    footer: 'account'
  },
  {
    description: 'bluesky recovery key notice',
    email: buildBlueskyRecoveryKeyNoticeEmail({
      recipientEmail: XSS,
      handle: XSS,
      recoveryKeyDid: XSS,
      contactEmail: XSS
    }),
    buttons: 0,
    footer: 'account'
  },
  ...LAPSE_NOTICES.map((notice): Case => ({
    description: `plan lapsed: ${notice}`,
    email: buildPlanLapsedEmail({
      recipientEmail: XSS,
      notice,
      readOnlyAt: 1_700_000_000_000,
      deleteAt: 1_710_000_000_000
    }),
    buttons: 1,
    footer: 'account' as const
  })),
  ...(['held', 'upheld', 'published', 'failed'] as const).map((state) => ({
    description: `held post: ${state}`,
    email: buildHeldPostEmail({
      recipientEmail: XSS,
      state,
      reasons: [XSS],
      text: `${XSS}\n${XSS}`,
      statusPath: '/@test/1'
    }),
    buttons: 1,
    footer: 'account' as const
  }))
]

/** A status with no actor, so getEmailStatusUrl falls back to its raw url. */
const actorlessHostileStatus = {
  ...hostileStatus,
  actor: undefined
} as unknown as EditableStatus

/**
 * The same hostile body from a LOCAL author. This branch runs markdown, which
 * does not sanitize, so it needs its own coverage — a suite whose fixtures are
 * all remote silently never exercises it, which is exactly how the missing
 * sanitize step survived review once already.
 */
const localHostileStatus = {
  ...hostileStatus,
  isLocalActor: true,
  text: 'Hi <img src="https://tracker.evil.example/p.gif" onerror="alert(1)"><script>alert(2)</script><style>body{display:none}</style>'
} as unknown as EditableStatus

const count = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1

describe('email design conformance', () => {
  it.each(cases)('$description renders a well-formed document', ({ email }) => {
    expect(email.html.startsWith('<!doctype html>')).toBe(true)
    expect(email.html).toContain('<html lang="en">')
    expect(email.html.trimEnd().endsWith('</html>')).toBe(true)
    expect(email.html).toContain('<body')
  })

  it.each(cases)(
    '$description declares the email head metadata',
    ({ email }) => {
      expect(email.html).toContain('<meta charset="utf-8">')
      expect(email.html).toContain('name="color-scheme"')
      expect(email.html).toContain('name="format-detection"')
    }
  )

  it.each(cases)('$description uses one fluid 600px column', ({ email }) => {
    expect(email.html).toContain(
      'style="width:100%;max-width:600px;table-layout:fixed;"'
    )
    // The Outlook ghost table, which cannot use max-width.
    expect(email.html).toContain('<!--[if mso]><table role="presentation"')
  })

  it.each(cases)(
    '$description hides a preheader from the body',
    ({ email }) => {
      expect(email.html).toContain('display:none')
      expect(email.html).toContain('mso-hide:all')
      expect(email.html).toContain('&zwnj;&nbsp;'.repeat(30))
    }
  )

  it.each(cases)(
    '$description titles the document with its subject',
    ({ email }) => {
      expect(email.subject.length).toBeGreaterThan(0)
      expect(email.html).toContain(
        `<title>${escapeHtml(email.subject)}</title>`
      )
    }
  )

  it.each(cases)(
    "$description draws the web app's Edged corners",
    ({ email }) => {
      // Panels and media are square and controls carry 2px, as the web's
      // --radius and --radius-ctl (docs/architecture.md, Radii). The round
      // avatar is the only other corner.
      const radii = new Set(
        Array.from(email.html.matchAll(/border-radius:([^;"]+)/g), (m) => m[1])
      )
      for (const radius of radii) {
        expect(['0', '2px', '50%']).toContain(radius)
      }
    }
  )

  it.each(cases)(
    '$description renders the expected number of call-to-action buttons',
    ({ email, buttons }) => {
      expect(count(email.html, 'bgcolor="#C25105"')).toBe(buttons)
    }
  )

  it.each(cases)(
    '$description uses the $footer footer',
    ({ email, footer }) => {
      if (footer === 'notification') {
        expect(email.html).toContain('Manage email notifications')
        expect(email.html).toContain(`https://${HOST}/settings/notifications`)
      } else {
        expect(email.html).toContain('This email was sent to')
        expect(email.html).not.toContain('Manage email notifications')
      }
    }
  )

  it.each(cases)('$description escapes every hostile input', ({ email }) => {
    // Assert on the sentinel itself, not on `"><`, which occurs legitimately at
    // every tag boundary.
    expect(email.html).not.toContain(XSS)
    expect(email.html).not.toContain('<script')
    expect(email.html).not.toContain('onerror=')
  })

  it.each(cases)('$description emits no dangerous url', ({ email }) => {
    expect(email.html).not.toContain('javascript:')
    expect(email.html).not.toContain('data:text/html')
  })

  it.each(cases)('$description emits no relative href or src', ({ email }) => {
    // A mail client has no origin to resolve one against.
    expect(email.html).not.toMatch(/(?:href|src)="\/(?!\/)/)
  })

  it.each(cases)(
    '$description leads with its own type tile only when it is a notification',
    ({ email, footer, icon }) => {
      expect(icon !== undefined).toBe(footer === 'notification')
      if (icon) {
        const tile = email.html.indexOf(typeIcon(icon).html)
        expect(tile).toBeGreaterThan(-1)
        expect(tile).toBeLessThan(email.html.indexOf('<h1'))
        expect(email.html.split('/email-icons/')).toHaveLength(2)
      } else {
        expect(email.html).not.toContain('/email-icons/')
      }
    }
  )

  it.each(cases)('$description inlines all styling', ({ email }) => {
    expect(email.html).not.toContain('class="')
    // Exactly one <style>: the MSO font conditional.
    expect(count(email.html, '<style')).toBe(1)
  })

  it.each(cases)(
    '$description leaves no unresolved template value',
    ({ email }) => {
      for (const rendered of [email.html, email.text, email.subject]) {
        expect(rendered).not.toContain('${')
        expect(rendered).not.toContain('undefined')
        expect(rendered).not.toContain('NaN')
        expect(rendered).not.toContain('[object Object]')
      }
    }
  )

  it.each(cases)('$description ships a usable plain-text part', ({ email }) => {
    expect(email.text.length).toBeGreaterThan(0)
    // Assert no LAYOUT markup leaked into the text alternative. A bare `<` is
    // deliberately NOT the test: these fixtures put one in the display name,
    // and a literal angle bracket in a text/plain body is correct — it is a
    // character the user typed, not markup.
    expect(email.text).not.toMatch(
      /<\/?(?:table|tr|td|div|p|a|span|h1|img|body|html|strong)[\s/>]/i
    )
    expect(email.text).not.toContain('style="')
  })

  it.each([
    {
      description: 'mention',
      email: buildMentionEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: actorlessHostileStatus
      })
    },
    {
      description: 'reply',
      email: buildReplyEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: actorlessHostileStatus
      })
    },
    {
      description: 'like',
      email: buildLikeEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: actorlessHostileStatus
      })
    },
    {
      description: 'boost',
      email: buildBoostEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: actorlessHostileStatus
      })
    }
  ])(
    '$description drops the button rather than link a hostile status url',
    ({ email }) => {
      // With no actor there is no local path, so getEmailStatusUrl returns the
      // remote-controlled status.url. The button builder must refuse it.
      expect(email.html).not.toContain('javascript:')
      expect(count(email.html, 'bgcolor="#C25105"')).toBe(0)
    }
  )

  it.each([
    {
      description: 'mention',
      email: buildMentionEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: localHostileStatus
      })
    },
    {
      description: 'reply',
      email: buildReplyEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: localHostileStatus
      })
    },
    {
      description: 'like',
      email: buildLikeEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: localHostileStatus
      })
    },
    {
      description: 'boost',
      email: buildBoostEmail({
        recipient: hostileActor,
        actor: hostileActor,
        status: localHostileStatus
      })
    }
  ])(
    '$description strips raw html from a LOCAL author post body',
    ({ email }) => {
      // The markdown branch does not sanitize on its own, so a local author
      // could otherwise plant a tracking pixel or a layout-breaking <style>
      // in another user's inbox.
      expect(email.html).not.toContain('<script')
      expect(email.html).not.toContain('<style>body')
      expect(email.html).not.toContain('onerror')
      expect(email.html).not.toContain('tracker.evil.example')
    }
  )
})

describe('email design brand', () => {
  const BRAND_HOST = 'run.example'
  const brand = { name: 'Run Club', domain: BRAND_HOST }
  const localActor: ActorProfile = {
    ...hostileActor,
    id: 'https://run.example/users/ann',
    username: 'ann',
    domain: BRAND_HOST,
    name: 'Ann'
  }
  // A local post whose markdown yields a root-relative hashtag link.
  const hashtagStatus = {
    ...hostileStatus,
    id: 'https://run.example/users/ann/statuses/1',
    actorId: localActor.id,
    actor: localActor,
    isLocalActor: true,
    text: 'Morning #run'
  } as unknown as EditableStatus

  const branded: Array<[string, RenderedEmail]> = [
    [
      'verify email',
      buildVerifyEmail({
        recipientEmail: 'a@b.c',
        verificationCode: CODE,
        brand
      })
    ],
    [
      'reset password',
      buildResetPasswordEmail({
        recipientEmail: 'a@b.c',
        passwordResetCode: CODE,
        brand
      })
    ],
    [
      'follow',
      buildFollowEmail({ recipient: localActor, actor: localActor, brand })
    ],
    [
      'like',
      buildLikeEmail({
        recipient: localActor,
        actor: localActor,
        status: hashtagStatus,
        brand
      })
    ]
  ]

  it.each(branded)('%s carries the wordmark and the brand host', (_, email) => {
    expect(email.html).toContain('Run Club')
    expect(email.html).toContain(BRAND_HOST)
    // The header logo is the one exception: it comes from the configured host
    // (an alias domain may redirect elsewhere and not serve public/ assets),
    // so only the links must stay off the configured host.
    expect(email.html).not.toContain(`href="https://${HOST}`)
  })

  it.each(branded)('%s builds every link on the brand domain', (_, email) => {
    const urls = [...email.html.matchAll(/href="(https?:[^"]+)"/g)].map(
      (match) => match[1]
    )
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url).toContain(`//${BRAND_HOST}`)
    // The logo img src is the one exception: it is served from the configured
    // host, never the brand domain.
    expect(email.html).toContain(`<img src="https://${HOST}/logo-nav.png"`)
    // Every other image src stays on the brand domain too. Three exceptions,
    // all identified by what the layout itself emits rather than by fixture
    // data: the header logo above and the type tile's glyph (configured host,
    // logo-nav.png and email-icons/), and the
    // quoted-actor avatar — the only 24px image the layout renders
    // (AVATAR_SIZE), which carries the actor's iconUrl as stored and so is
    // off the brand domain by design.
    const images = [...email.html.matchAll(/<img\s[^>]*>/g)].map(
      (match) => match[0]
    )
    for (const image of images) {
      if (image.includes(`src="https://${HOST}/logo-nav.png"`)) continue
      // The type tile's glyph is a layout asset like the logo.
      if (image.includes(`src="https://${HOST}/email-icons/`)) continue
      if (image.includes('width="24"')) continue
      const src = image.match(/src="([^"]+)"/)?.[1] ?? ''
      expect(src).toContain(`//${BRAND_HOST}`)
    }
  })

  it('absolutizes a post body link and the actor link on the brand', () => {
    const email = buildLikeEmail({
      recipient: localActor,
      actor: localActor,
      status: hashtagStatus,
      brand
    })
    expect(email.html).toContain(`href="https://${BRAND_HOST}/tags/run"`)
    expect(email.html).toContain(`https://${BRAND_HOST}/@ann`)
    expect(email.html).not.toContain(`href="https://${HOST}/`)
  })

  it('keeps the primary host in the body links without a brand', () => {
    const email = buildLikeEmail({
      recipient: localActor,
      actor: localActor,
      status: hashtagStatus
    })
    expect(email.html).toContain(`href="https://${HOST}/tags/run"`)
  })
})
