import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { FitnessFileManagement } from '@/lib/components/settings/FitnessFileManagement'
import { FitnessImport } from '@/lib/components/settings/FitnessImport'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { STUCK_PROCESSING_THRESHOLD_MS } from '@/lib/services/fitness-files/processingState'
import {
  getUnfinishedFileState,
  getUnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'
import { getQuotaLimit } from '@/lib/services/medias/quota'
import type { FitnessFile } from '@/lib/types/database/fitnessFile'
import { getActorProfile } from '@/lib/types/domain/actor'
import { getMention } from '@/lib/types/domain/actorHelpers'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness files'
}

// "Not processed" lists this many of the newest; it says how many more there are.
const UNFINISHED_LIMIT = 100

const toFileItem = (fitnessFile: FitnessFile) => ({
  id: fitnessFile.id,
  actorId: fitnessFile.actorId,
  fileName: fitnessFile.fileName,
  fileType: fitnessFile.fileType,
  mimeType: fitnessFile.mimeType,
  bytes: fitnessFile.bytes,
  description: fitnessFile.description,
  createdAt: fitnessFile.createdAt,
  url: `/api/v1/fitness-files/${fitnessFile.id}`,
  statusId: fitnessFile.statusId ?? undefined,
  importStatus: fitnessFile.importStatus ?? undefined,
  importError: fitnessFile.importError ?? null,
  mapError: fitnessFile.mapError ?? null,
  hasMapData: fitnessFile.hasMapData ?? false,
  isPrimary: fitnessFile.isPrimary ?? true,
  importBatchId: fitnessFile.importBatchId ?? undefined
})

type PageSearchParams = {
  page?: string
  limit?: string
  /** A staged Web Share Target handoff (FitnessImport reads it). */
  share?: string
}

const Page = async ({
  searchParams
}: {
  searchParams: PageSearchParams | Promise<PageSearchParams>
}) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const params = await Promise.resolve(searchParams)
  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    // A share handed here survives signing in again, as on /app: the staged
    // files stay on the device and `resolveSignInRedirect` honours this.
    const share = typeof params.share === 'string' ? params.share : null
    return redirect(
      share
        ? `/auth/signin?redirectBack=${encodeURIComponent(`/fitness/files?share=${encodeURIComponent(share)}`)}`
        : '/auth/signin'
    )
  }

  const actorHandle = actor
    ? getMention(getActorProfile(actor), true)
    : undefined

  const rawPage = Number.parseInt(params.page || '1', 10)
  const page = Number.isNaN(rawPage) ? 1 : Math.max(1, Math.min(10000, rawPage))
  const parsedLimit = parseInt(params.limit || '25', 10)
  const itemsPerPage = [25, 50, 100].includes(parsedLimit) ? parsedLimit : 25

  const [limit, mediaUsed, fitnessUsed, result, unfinished, retriableBatchIds] =
    await Promise.all([
      getQuotaLimit(database, actor.account.id),
      database.getStorageUsageForAccount({
        accountId: actor.account.id
      }),
      database.getFitnessStorageUsageForAccount({
        accountId: actor.account.id
      }),
      // The dated list holds only finished files; the rest are listed
      // above Storage, under "Not processed".
      database.getFitnessFilesWithStatusForAccount({
        accountId: actor.account.id,
        limit: itemsPerPage,
        page,
        finishedOnly: true
      }),
      database.getUnfinishedFitnessFiles({
        accountId: actor.account.id,
        limit: UNFINISHED_LIMIT
      }),
      // Computed across ALL the actor's files (not just the current page) so the
      // "Retry all failed" button is visible whenever a retry would do work.
      database.getRetriableFitnessImportBatchIds({
        actorId: actor.id,
        stuckBefore: new Date(Date.now() - STUCK_PROCESSING_THRESHOLD_MS)
      })
    ])

  const now = Date.now()
  const unfinishedFiles = unfinished.items.flatMap((fitnessFile) => {
    const state = getUnfinishedFileState(fitnessFile, now)
    if (!state) return []
    return [
      {
        ...toFileItem(fitnessFile),
        state,
        retry: getUnfinishedRetryTarget(fitnessFile, state, actor.id),
        since: fitnessFile.updatedAt
      }
    ]
  })

  const used = mediaUsed + fitnessUsed

  return (
    <div className="space-y-6">
      <PageHeader
        title="Files"
        description="Import activities and manage your fitness file storage."
      />
      <FitnessFileManagement
        used={used}
        limit={limit}
        fitnessFiles={result.items.map(toFileItem)}
        unfinishedFiles={unfinishedFiles}
        unfinishedTotal={unfinished.total}
        hasRetriableImport={retriableBatchIds.length > 0}
        currentPage={page}
        itemsPerPage={itemsPerPage}
        totalItems={result.total}
      >
        <FitnessImport actorHandle={actorHandle} />
      </FitnessFileManagement>
    </div>
  )
}

export default Page
