'use server'

import { getDatabase } from '@/lib/database'
import { readConfirmationCode } from '@/lib/services/auth/confirmationCode'

export type ConfirmAccountState = { status: 'idle' | 'verified' | 'invalid' }

// Consumes a sign-up confirmation code. It runs only when the person presses
// "Confirm account": opening the emailed link (a GET, which mail scanners and
// link previews make too) shows the button and changes nothing. Next checks a
// server action's Origin against the host, so another site cannot post it.
// Only a code this server signed is looked up (`signConfirmationCode`): the
// stored value alone, read from the database, confirms nothing.
export const confirmAccount = async (
  _previous: ConfirmAccountState,
  formData: FormData
): Promise<ConfirmAccountState> => {
  const mailedCode = formData.get('verificationCode')
  if (typeof mailedCode !== 'string') return { status: 'invalid' }

  const verificationCode = readConfirmationCode(mailedCode)
  if (!verificationCode) return { status: 'invalid' }

  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const account = await database.verifyAccount({ verificationCode })
  return { status: account ? 'verified' : 'invalid' }
}
