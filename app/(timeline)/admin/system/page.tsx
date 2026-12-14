import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { Badge } from '@/lib/components/ui/badge'
import { getConfig } from '@/lib/config'
import { getDatabase, getKysely } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getSemanticLayer } from '@/lib/services/search/semantic/semanticSearch'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'
import packageJson from '@/package.json'

import { getSystemServices } from './systemServices'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'System'
}

const Page = async () => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const admin = await getAdminFromSession(database, session)
  if (!admin) return redirect('/')

  const version = packageJson.version
  const config = getConfig()
  // A provider alone does not turn semantic search on: the database needs
  // pgvector and its tables. A failed check reads as not ready.
  const semanticReady = config.searchEmbeddings
    ? Boolean(
        await Promise.resolve()
          .then(() => getSemanticLayer(getKysely()))
          .catch(() => null)
      )
    : false
  const services = getSystemServices(config, { semanticReady })

  return (
    <div className="space-y-6">
      <PageHeader
        title="System"
        description={
          <>
            Version <span className="font-mono">{version}</span>
          </>
        }
      />

      <Section title="Services" description="Set in the server’s environment.">
        <FramedList aria-label="Services">
          {services.map((service) => (
            <FramedListItem
              key={service.name}
              className="flex items-start justify-between gap-4"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium">{service.name}</p>
                <p className="text-muted-foreground text-xs">{service.hint}</p>
              </div>
              <Badge
                tone={service.on ? 'success' : 'gray'}
                className="shrink-0"
              >
                {service.on ? 'On' : 'Off'}
              </Badge>
            </FramedListItem>
          ))}
        </FramedList>
      </Section>
    </div>
  )
}

export default Page
