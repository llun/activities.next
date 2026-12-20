import { ActorProfile } from '@/lib/types/domain/actor'

import { buildBlueskyReplyFailedEmail } from './blueskyReplyFailed'

// No local vi.mock of '@/lib/config': the global mock in
// test/setup/vitest.setup.ts supplies getBaseURL and buildBaseURL.
const HOST = 'test.llun.dev'

const actor: ActorProfile = {
  id: `https://${HOST}/users/testuser`,
  username: 'testuser',
  domain: HOST,
  followersUrl: `https://${HOST}/users/testuser/followers`,
  inboxUrl: `https://${HOST}/users/testuser/inbox`,
  sharedInboxUrl: `https://${HOST}/inbox`,
  followingCount: 10,
  followersCount: 20,
  statusCount: 5,
  lastStatusAt: 1000,
  createdAt: 1000
}

const build = () =>
  buildBlueskyReplyFailedEmail({
    recipient: actor,
    reason: 'Bluesky did not answer for 30 minutes.',
    text: 'Great ride <b>today</b> & see you Sunday'
  })

describe('buildBlueskyReplyFailedEmail', () => {
  it('says the reply was not posted, with the host, in the subject', () => {
    expect(build().subject).toBe(
      `Your reply was not posted to Bluesky from ${HOST}`
    )
  })

  it('carries the reason and the reply text in both bodies, escaped in the HTML', () => {
    const email = build()
    expect(email.text).toContain('Bluesky did not answer for 30 minutes.')
    expect(email.text).toContain('Great ride <b>today</b> & see you Sunday')
    expect(email.html).toContain(
      'Great ride &lt;b&gt;today&lt;/b&gt; &amp; see you Sunday'
    )
    expect(email.html).not.toContain('<b>today</b>')
  })

  it('calls a failed quote a quote', () => {
    const email = buildBlueskyReplyFailedEmail({
      recipient: actor,
      reason: 'Bluesky does not let you quote this post.',
      text: 'Look at this',
      kind: 'quote'
    })
    expect(email.subject).toContain('Your quote was not posted to Bluesky')
    expect(email.text).toContain('The quote was removed')
    expect(email.text).toContain('Your quote:')
    expect(email.text).not.toContain('reply')
  })

  it('keeps the line breaks of a multi-line reply', () => {
    const email = buildBlueskyReplyFailedEmail({
      recipient: actor,
      reason: 'Bluesky did not answer for 30 minutes.',
      text: 'First line\n\nSecond line'
    })
    expect(email.html).toMatch(/First line<\/p>[\s\S]*<p[^>]*>Second line/)
  })

  it('says a reply of images alone had no text, with no empty quote', () => {
    const email = buildBlueskyReplyFailedEmail({
      recipient: actor,
      reason: 'An image in this reply could not be read.',
      text: ''
    })
    expect(email.text).toContain(
      'An image in this reply could not be read. The reply was removed. It had images and no text.'
    )
    expect(email.text).not.toContain('Your reply:')
    expect(email.text).not.toContain('its text is below')
  })

  it('ends a reason Bluesky left without a full stop before the next sentence', () => {
    const email = buildBlueskyReplyFailedEmail({
      recipient: actor,
      reason: 'Bluesky did not accept the reply. Too long',
      text: 'Hi'
    })
    expect(email.text).toContain(
      'Bluesky did not accept the reply. Too long. The reply was removed'
    )
  })

  it('keeps a blank line between paragraphs apart from a single line break', () => {
    const email = buildBlueskyReplyFailedEmail({
      recipient: actor,
      reason: 'Bluesky did not answer for 30 minutes.',
      text: 'One\nTwo\n\nThree'
    })
    const margins = [
      ...email.html.matchAll(/margin:0 0 (\d+)px[^>]*>(One|Two|Three)</g)
    ].map(([, margin, line]) => [line, margin])
    expect(margins).toEqual([
      ['One', '4'],
      ['Two', '20'],
      ['Three', '20']
    ])
  })

  it('links to Notifications and names the toggle that sent it', () => {
    const email = build()
    expect(email.html).toContain(`https://${HOST}/notifications`)
    expect(email.text).toContain('Bluesky replies not posted')
  })
})
