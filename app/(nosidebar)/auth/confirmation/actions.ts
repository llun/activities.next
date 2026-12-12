'use server'

import { getDatabase } from '@/lib/database'

export type ConfirmAccountState = { status: 'idle' | 'verified' | 'invalid' }

// Consumes a sign-up confirmation code. It runs only when the person presses
// "Confirm account": opening the emailed link (a GET, which mail scanners and
// link previews make too) shows the button and changes nothing. Next checks a
// server action's Origin against the host, so another site cannot post it.
export const confirmAccount = async (
  _previous: ConfirmAccountState,
  formData: FormData
): Promise<ConfirmAccountState> => {
  const code = formData.get('verificationCode')
  if (typeof code !== 'string' || !code) return { status: 'invalid' }

  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const account = await database.verifyAccount({ verificationCode: code })
  return { status: account ? 'verified' : 'invalid' }
}
