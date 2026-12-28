import { buildVerifyEmail } from './verifyEmail'

const HOST = 'test.llun.dev'
const BASE_URL = `https://${HOST}`

const build = (verificationCode = 'code-123') =>
  buildVerifyEmail({ recipientEmail: 'anna@example.com', verificationCode })

describe('buildVerifyEmail', () => {
  it('renders the subject, headline and account footer', () => {
    const { subject, html, text } = build()
    // The subject is the one the confirmations endpoint already used.
    expect(subject).toBe('Confirm your account')
    expect(html).toContain('Confirm your account')
    expect(text).toContain('Confirm your account')
    expect(html).toContain('This email was sent to anna@example.com')
  })

  it('links the confirmation url on the configured host', () => {
    const url = `${BASE_URL}/auth/confirmation?verificationCode=code-123`
    const { html, text } = build()
    expect(html).toContain(`href="${url}"`)
    expect(html).toContain('>Confirm account</a>')
    expect(text).toContain(`Confirm account: ${url}`)
  })

  it('carries the page to come back to in the link', () => {
    const url = `${BASE_URL}/auth/confirmation?verificationCode=code-123&redirectBack=%2F%40ada%40example.com%2F0198c1f2-7a3b-7c4d-8e5f-0123456789ab`
    const { text, html } = buildVerifyEmail({
      recipientEmail: 'anna@example.com',
      verificationCode: 'code-123',
      returnPath: '/@ada@example.com/0198c1f2-7a3b-7c4d-8e5f-0123456789ab'
    })
    expect(text).toContain(`Confirm account: ${url}`)
    expect(html).toContain(`href="${url.replaceAll('&', '&amp;')}"`)
  })

  it('repeats the url as copyable text for clients that strip links', () => {
    expect(build().html).toContain('Or open this link in your browser:')
  })

  it('percent-encodes the verification code', () => {
    expect(build('a b/c').html).toContain('verificationCode=a%20b%2Fc')
  })

  it('tells an unintended recipient they can ignore it', () => {
    expect(build().text).toContain(
      `If you didn't create an account on ${HOST}, you can safely ignore this email.`
    )
  })

  it('links and names the account actor domain when one is given', () => {
    const url =
      'https://actors.example/auth/confirmation?verificationCode=code-123'
    const { html, text } = buildVerifyEmail({
      recipientEmail: 'anna@example.com',
      verificationCode: 'code-123',
      domain: 'actors.example'
    })
    expect(html).toContain(`href="${url}"`)
    expect(text).toContain(`Confirm account: ${url}`)
    expect(text).toContain('finish creating your account on actors.example.')
    expect(html).not.toContain(`href="${BASE_URL}/auth/confirmation`)
  })
})

describe('buildVerifyEmail brand', () => {
  const brand = { name: 'Run Club', domain: 'run.example' }

  it('names the brand in the wordmark, copy and link', () => {
    const { html, text } = buildVerifyEmail({
      recipientEmail: 'anna@example.com',
      verificationCode: 'code-123',
      brand
    })
    expect(html).toContain('>Run Club</td>')
    expect(html).toContain(
      'href="https://run.example/auth/confirmation?verificationCode=code-123"'
    )
    expect(text).toContain('creating your account on run.example.')
    expect(text).not.toContain(HOST)
  })
})
