import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  RANGE_ADDRESS_PARAMS,
  pickAddressParams
} from '@/lib/utils/addressParams'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { TrainingView } from './TrainingView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness training'
}

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Training"
        description="Fitness, fatigue and form from your training load. Only you can see it."
      />
      <TrainingView
        initialParams={pickAddressParams(
          await searchParams,
          RANGE_ADDRESS_PARAMS
        )}
      />
    </div>
  )
}

export default Page
