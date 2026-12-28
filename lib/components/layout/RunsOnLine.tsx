import { FC } from 'react'

import { PRODUCT_NAME } from '@/lib/services/domains/domainDisplayName'

interface Props {
  /** The visited domain's own name (`getDomainOwnName`). */
  domainName: string | null
}

/** What this server is, in the footer of every signed-out page. */
export const RunsOnLine: FC<Props> = ({ domainName }) => {
  const name = (
    <strong className="font-semibold text-foreground [overflow-wrap:anywhere]">
      {domainName ?? PRODUCT_NAME}
    </strong>
  )
  return domainName ? (
    <>
      {name} runs on {PRODUCT_NAME}
    </>
  ) : (
    <>{name} — a self-hosted social + fitness server on the Fediverse.</>
  )
}
