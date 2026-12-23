import Link from 'next/link'
import { FC } from 'react'

import { BILLING_PATH } from '@/lib/services/billing/plans'
import {
  PLAN_PAGE_NAME,
  isStorageFullMessage
} from '@/lib/services/medias/storageFull'

/**
 * An error as it is, with the way to Plan & payment where the server says that
 * more storage can be had there.
 */
export const StorageFullText: FC<{ children: string }> = ({
  children: message
}) => {
  const at = isStorageFullMessage(message)
    ? message.lastIndexOf(PLAN_PAGE_NAME)
    : -1
  if (at < 0) return message
  return (
    <>
      {message.slice(0, at)}
      <Link href={BILLING_PATH} className="underline underline-offset-2">
        {PLAN_PAGE_NAME}
      </Link>
      {message.slice(at + PLAN_PAGE_NAME.length)}
    </>
  )
}
