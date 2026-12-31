import { Database } from '@/lib/database/types'
import { readConfirmationCode } from '@/lib/services/auth/confirmationCode'
import { sendMail } from '@/lib/services/email'
import { resolveMemberEmailIdentity } from '@/lib/services/email/sender'

import { sendConfirmationEmail } from './sendConfirmationEmail'

vi.mock('@/lib/services/email', () => ({
  sendMail: vi.fn()
}))

vi.mock('@/lib/services/email/sender', () => ({
  resolveMemberEmailIdentity: vi.fn()
}))

const STORED_CODE = 'stored-verification-code'

describe('sendConfirmationEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(resolveMemberEmailIdentity).mockResolvedValue({
      domain: 'llun.test'
    } as Awaited<ReturnType<typeof resolveMemberEmailIdentity>>)
  })

  it('mails a signed code, so the stored one is not enough to confirm', async () => {
    await sendConfirmationEmail({
      database: {} as Database,
      recipient: 'ana@example.com',
      verificationCode: STORED_CODE
    })

    expect(sendMail).toHaveBeenCalledTimes(1)
    const { content } = vi.mocked(sendMail).mock.calls[0][0]
    const mailed = content.text.match(/verificationCode=([^\s&]+)/)?.[1] ?? ''
    expect(mailed).not.toBe(STORED_CODE)
    expect(readConfirmationCode(decodeURIComponent(mailed))).toBe(STORED_CODE)
  })
})
