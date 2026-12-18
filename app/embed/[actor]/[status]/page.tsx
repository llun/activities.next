import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { FC } from 'react'

import { getDatabase } from '@/lib/database'
import { loadStatusEmbed } from '@/lib/services/embed/statusEmbed'

import { StatusEmbedCard } from './StatusEmbedCard'

// Counts are read on every request (proxy.ts gives the response a short
// private cache), which is what keeps an embedded card up to date.
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Post',
  robots: { index: false, follow: false }
}

interface PageProps {
  params: Promise<{ actor: string; status: string }>
}

// `/embed/@user/<id>`: the compact card public/embed.js frames on another
// site. Framable by any site (`frame-ancestors *`, no X-Frame-Options: every
// `/embed/*` path gets that from proxy.ts and next.config.ts). Anonymous by
// construction: no session and no request header is read, so every visitor
// sees exactly the same card for a path. Anything loadStatusEmbed refuses is a
// 404.
const Page: FC<PageProps> = async ({ params }) => {
  const { actor, status } = await params
  const database = getDatabase()
  if (!database) notFound()

  const embed = await loadStatusEmbed({
    database,
    actorParam: actor,
    statusParam: status
  })
  if (!embed) notFound()

  return <StatusEmbedCard embed={embed} />
}

export default Page
