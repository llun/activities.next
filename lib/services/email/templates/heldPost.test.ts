import { type HeldPostEmailParams, buildHeldPostEmail } from './heldPost'

const build = (params: Partial<HeldPostEmailParams> = {}) =>
  buildHeldPostEmail({
    recipientEmail: 'anna@example.com',
    state: 'held',
    reasons: ['violence'],
    text: 'My words',
    brand: { name: 'Pay', domain: 'pay.example' },
    ...params
  })

describe('buildHeldPostEmail', () => {
  it.each(['held', 'upheld', 'failed'] as const)(
    'leads from a %s post to Drafts on the author’s own domain, with its text',
    (state) => {
      const { subject, text } = build({ state })
      expect(subject).toContain('pay.example')
      expect(text).toContain('https://pay.example/drafts')
      expect(text).toContain('My words')
    }
  )

  it('says why a post is kept back', () => {
    expect(build().text).toContain('Reason: violence.')
    expect(build({ reasons: [] }).text).not.toContain('Reason')
  })

  it('leads to a post that went out', () => {
    expect(
      build({ state: 'published', statusPath: '/@anna/1' }).text
    ).toContain('https://pay.example/@anna/1')
  })

  it('leaves the text out of a post of pictures alone', () => {
    expect(build({ text: ' \n' }).text).not.toContain('Your post:')
  })
})
