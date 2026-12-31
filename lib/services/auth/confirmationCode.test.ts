import crypto from 'crypto'

import { getConfig } from '@/lib/config'

import { readConfirmationCode, signConfirmationCode } from './confirmationCode'

const STORED_CODE = 'mEfFh0dF3J8m0wq1cQ-2k_5tYbN7uV9xZaLrPsTgWiE'

describe('confirmationCode', () => {
  it('reads back the stored code of a link this server signed', () => {
    const mailed = signConfirmationCode(STORED_CODE)

    expect(mailed).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/)
    expect(readConfirmationCode(mailed)).toBe(STORED_CODE)
  })

  it('signs the same code the same way, so a resent link is the same link', () => {
    expect(signConfirmationCode(STORED_CODE)).toBe(
      signConfirmationCode(STORED_CODE)
    )
  })

  it('refuses the stored code on its own', () => {
    expect(readConfirmationCode(STORED_CODE)).toBeNull()
  })

  it.each([
    ['an empty value', ''],
    ['a lone dot', '.'],
    ['an empty signature', `${STORED_CODE}.`],
    ['a signature with no code', signConfirmationCode(STORED_CODE).slice(43)],
    ['a made-up signature', `${STORED_CODE}.${'A'.repeat(43)}`],
    [
      'the signature of another code',
      `${STORED_CODE}.${signConfirmationCode('another-code').split('.')[1]}`
    ],
    ['a trailing character', `${signConfirmationCode(STORED_CODE)}A`]
  ])('refuses %s', (_description, mailed) => {
    expect(readConfirmationCode(mailed)).toBeNull()
  })

  it('refuses an HMAC keyed with the server secret itself', () => {
    const signature = crypto
      .createHmac('sha256', getConfig().secretPhase)
      .update(STORED_CODE)
      .digest('base64url')

    expect(readConfirmationCode(`${STORED_CODE}.${signature}`)).toBeNull()
  })

  it('refuses a code signed with another secret', () => {
    const config = getConfig()
    vi.mocked(getConfig).mockReturnValueOnce({
      ...config,
      secretPhase: 'the secret of another server'
    })
    const mailed = signConfirmationCode(STORED_CODE)

    expect(readConfirmationCode(mailed)).toBeNull()
  })
})
