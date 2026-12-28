import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { REGENERATE_FITNESS_MAPS_JOB_NAME } from '@/lib/jobs/names'
import { generateRouteAltText } from '@/lib/services/altText/openai'
import { getFitnessFile } from '@/lib/services/fitness-files'
import {
  buildRideRouteMapAltText,
  isRideActivity
} from '@/lib/services/fitness-files/activityCaption'
import { addElevationBand } from '@/lib/services/fitness-files/elevationBand'
import { deleteEmailMapImage } from '@/lib/services/fitness-files/emailMapImage'
import { generateMapImage } from '@/lib/services/fitness-files/generateMapImage'
import { toImportErrorMessage } from '@/lib/services/fitness-files/importError'
import {
  ROUTE_MAP_ATTACHMENT_NAME,
  findRouteMapAttachments,
  getAttachmentMediaIds,
  removeRouteMapAttachmentsAndMedia
} from '@/lib/services/fitness-files/mapAttachments'
import {
  isParseableFitnessFileType,
  parseFitnessFile
} from '@/lib/services/fitness-files/parseFitnessFile'
import {
  getFitnessPrivacyLocations,
  getVisibleSegments
} from '@/lib/services/fitness-files/privacy'
import {
  ROUTE_MAP_REMOVAL_ERROR,
  ROUTE_MAP_UPDATE_ERROR,
  owesRouteMapUpdate,
  sendRouteMapUpdate
} from '@/lib/services/fitness-files/sendRouteMapUpdate'
import { saveMedia } from '@/lib/services/medias'
import { getSavedMediaAttachmentMetadata } from '@/lib/services/medias/attachmentMediaMetadata'
import { getAttachmentMediaPath } from '@/lib/utils/getAttachmentMediaPath'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { createJobHandle } from './createJobHandle'

const JobData = z.object({
  actorId: z.string(),
  fitnessFileIds: z.array(z.string()).min(1)
})

const getFitnessFileBuffer = async (
  database: Database,
  fitnessFileId: string
): Promise<Buffer> => {
  const data = await getFitnessFile(database, fitnessFileId)
  if (!data) {
    throw new Error('Fitness file not found in storage')
  }

  if (data.type === 'buffer') {
    return data.buffer
  }

  const response = await fetch(data.redirectUrl)
  if (!response.ok) {
    throw new Error(
      `Failed to download fitness file from redirect URL (${response.status})`
    )
  }

  return Buffer.from(await response.arrayBuffer())
}

export const regenerateFitnessMapsJob = createJobHandle(
  REGENERATE_FITNESS_MAPS_JOB_NAME,
  async (database, message) => {
    const { actorId, fitnessFileIds } = JobData.parse(message.data)

    const actor = await database.getActorFromId({ id: actorId })
    if (!actor || !actor.account) {
      logger.error({
        message: 'Failed to regenerate fitness maps: actor not found',
        actorId
      })
      return
    }

    const privacySettings = await database.getFitnessSettings({
      actorId,
      serviceType: 'general'
    })
    const privacyLocation = getFitnessPrivacyLocations(privacySettings)

    // By status, the files that owe the Update, and whether an earlier run did.
    const statusesNeedingUpdate = new Map<
      string,
      { fitnessFileIds: string[]; changedEarlier: boolean }
    >()
    // Per status, the route maps this run attached, and the ones it replaced
    // or removed.
    const newMapAttachmentIds = new Map<string, string[]>()
    const oldMapAttachmentIds = new Map<string, string[]>()

    for (const fitnessFileId of fitnessFileIds) {
      // What `mapError` must keep saying until other servers are told about a
      // changed map, through a crash or a failure of this run.
      let owedUpdateError: string | null = null
      try {
        const fitnessFile = await database.getFitnessFile({ id: fitnessFileId })
        if (!fitnessFile) {
          throw new Error('Fitness file not found')
        }

        if (fitnessFile.actorId !== actorId || !fitnessFile.statusId) {
          throw new Error(
            'Fitness file is not linked to the actor or an existing status'
          )
        }

        const statusId = fitnessFile.statusId
        const status = await database.getStatus({
          statusId,
          withReplies: false
        })
        if (!status) {
          throw new Error('Status not found for fitness file')
        }

        const oldMapAttachments = await findRouteMapAttachments({
          database,
          accountId: actor.account.id,
          statusId,
          mapImagePath: fitnessFile.mapImagePath
        })
        const oldAttachmentIds = oldMapAttachments.map((item) => item.id)
        const oldMediaIds = getAttachmentMediaIds(oldMapAttachments)
        const changedEarlier = owesRouteMapUpdate(fitnessFile.mapError)
        if (changedEarlier) owedUpdateError = ROUTE_MAP_UPDATE_ERROR
        const oweUpdate = () => {
          owedUpdateError = ROUTE_MAP_UPDATE_ERROR
          const owed = statusesNeedingUpdate.get(statusId)
          statusesNeedingUpdate.set(statusId, {
            fitnessFileIds: [...(owed?.fitnessFileIds ?? []), fitnessFileId],
            changedEarlier: changedEarlier || (owed?.changedEarlier ?? false)
          })
        }
        oldMapAttachmentIds.set(statusId, [
          ...(oldMapAttachmentIds.get(statusId) ?? []),
          ...oldAttachmentIds
        ])

        // A status carries at most one route map, owned by its primary fitness
        // file. A non-primary file (e.g. the second device of a merged
        // same-ride post) must not contribute its own map, otherwise the post
        // renders duplicate images. Heal such a file by removing any stray map
        // it owns and marking it done, without parsing or regenerating.
        if (fitnessFile.isPrimary === false) {
          if (oldAttachmentIds.length > 0 || changedEarlier) {
            oweUpdate()
            await database.updateFitnessFileActivityData(fitnessFileId, {
              mapError: owedUpdateError
            })
          }
          // Contained like the other cleanup call: a stray map this file must
          // not own is worth removing, but failing to remove it is not worth
          // marking a fully parsed activity `failed` and hiding it everywhere.
          try {
            await removeRouteMapAttachmentsAndMedia({
              database,
              accountId: actor.account.id,
              statusId,
              attachmentIds: oldAttachmentIds,
              mediaIds: oldMediaIds
            })
          } catch (error) {
            logger.error({
              message: 'Failed to remove a stray route map from a merged post',
              actorId,
              fitnessFileId,
              err: toLoggableError(error)
            })
          }

          await database.updateFitnessFileActivityData(fitnessFileId, {
            hasMapData: false,
            mapImagePath: null,
            mapImageEmailPath: null,
            // This file is not supposed to own a map, so an earlier failure to
            // produce one is not a pending problem. An owed Update is.
            mapError: owedUpdateError
          })
          await deleteEmailMapImage({
            database,
            fitnessFileId,
            mapImageEmailPath: fitnessFile.mapImageEmailPath
          })
          await database.updateFitnessFileProcessingStatus(
            fitnessFileId,
            'completed'
          )

          continue
        }

        const fitnessBuffer = await getFitnessFileBuffer(
          database,
          fitnessFileId
        )
        if (!isParseableFitnessFileType(fitnessFile.fileType)) {
          throw new Error(
            `Unsupported fitness file type for map regeneration: ${fitnessFile.fileType}`
          )
        }
        const activityData = await parseFitnessFile({
          fileType: fitnessFile.fileType,
          buffer: fitnessBuffer
        })

        const visibleSegments = getVisibleSegments(
          activityData.coordinates,
          privacyLocation
        )
        const filteredCoordinates = visibleSegments.flat()

        // Set when this run's outcome is "this file should have no map".
        let removeRecordedMap = false
        // A map that cannot be rendered or stored is NOT a failed file. The
        // activity is untouched by this job and still fully usable, while
        // `processingStatus: 'failed'` would hide it from the status detail
        // dashboard, the post's stat grid, the fitness overview, the profile's
        // Fitness tab and every stats/heatmap rollup. Record the reason, keep
        // the map the file already had, and leave the file `completed` — the
        // same policy processFitnessFileJob applies on the import path.
        let mapErrorMessage: string | undefined

        if (filteredCoordinates.length >= 2) {
          try {
            const routeMapImage = await generateMapImage({
              coordinates: filteredCoordinates,
              routeSegments: visibleSegments
            })

            if (!routeMapImage) {
              throw new Error('Generated map image buffer is empty')
            }

            // A ride's map carries its elevation band in the image itself, so
            // every app that shows the post shows the profile too.
            const mapImageBuffer = isRideActivity(activityData)
              ? await addElevationBand(
                  routeMapImage,
                  activityData,
                  privacyLocation
                )
              : routeMapImage

            const mapImageBytes = new Uint8Array(mapImageBuffer)
            const { altText } = getConfig()
            const isRouteDescriptionEnabled =
              privacySettings?.generateRouteDescription ?? false
            const aiDescription =
              altText && isRouteDescriptionEnabled
                ? ((await generateRouteAltText(
                    altText,
                    mapImageBuffer,
                    'image/png'
                  )) ?? undefined)
                : undefined
            // Without an AI description a ride's map still says what it shows:
            // the distance and climbing, never a place.
            const rideAltText = buildRideRouteMapAltText(activityData)
            const description = aiDescription ?? rideAltText ?? undefined

            const storedMap = await saveMedia(
              database,
              actor,
              {
                file: new File(
                  [mapImageBytes],
                  `${fitnessFileId}-route-map.png`,
                  {
                    type: 'image/png'
                  }
                ),
                ...(description ? { description } : {})
              },
              { skipUploadCheck: true, jpegChromaSubsampling: '4:4:4' }
            )

            if (!storedMap) {
              throw new Error('Failed to store generated route map image')
            }

            const newMapAttachment = await database.createAttachment({
              actorId,
              statusId,
              mediaType: storedMap.mime_type,
              url: storedMap.url,
              width: storedMap.meta.original.width,
              height: storedMap.meta.original.height,
              // The alt text every reader gets (the web, Mastodon apps,
              // federation): a ride's plain words, never the AI description,
              // which may name a place. Bluesky copies leave the map out.
              name: rideAltText ?? ROUTE_MAP_ATTACHMENT_NAME,
              isRouteMap: true,
              mediaId: storedMap.id,
              ...getSavedMediaAttachmentMetadata(storedMap)
            })
            newMapAttachmentIds.set(statusId, [
              ...(newMapAttachmentIds.get(statusId) ?? []),
              newMapAttachment.id
            ])

            oweUpdate()
            await database.updateFitnessFileActivityData(fitnessFileId, {
              hasMapData: true,
              mapImagePath: getAttachmentMediaPath(storedMap.url),
              mapImageEmailPath: null,
              mapError: owedUpdateError
            })
          } catch (error) {
            mapErrorMessage = toImportErrorMessage(
              error,
              'Unknown route map generation error'
            )
            logger.error({
              message: 'Failed to regenerate route map for fitness activity',
              actorId,
              fitnessFileId,
              error: mapErrorMessage,
              err: toLoggableError(error)
            })
          }
        } else {
          // Nothing left to draw — the privacy case this job exists for. The
          // pointer to the map being removed is kept until the removal below
          // actually succeeds: it is the only thing that can identify that
          // attachment on a later run, and the route it shows is the one the
          // owner just hid.
          removeRecordedMap = true
          if (oldAttachmentIds.length > 0 || changedEarlier) {
            oweUpdate()
            await database.updateFitnessFileActivityData(fitnessFileId, {
              mapError: owedUpdateError
            })
          }
        }

        if (mapErrorMessage) {
          if (changedEarlier) oweUpdate()
          // This run produced no replacement, so the removal below must not
          // run: dropping the old map and its email copy would turn a failed
          // regeneration into data loss. Record the reason and stop here.
          //
          // Contained: letting a write failure reach the catch below would mark
          // an untouched, fully usable activity `failed` and hide it everywhere
          // — the outcome this branch exists to avoid.
          try {
            await database.updateFitnessFileActivityData(fitnessFileId, {
              mapError: mapErrorMessage
            })
            await database.updateFitnessFileProcessingStatus(
              fitnessFileId,
              'completed'
            )
          } catch (writeError) {
            logger.error({
              message: 'Failed to record the route map regeneration failure',
              actorId,
              fitnessFileId,
              err: toLoggableError(writeError)
            })
          }
          continue
        }

        // Contained: the replacement already exists by now, so a cleanup
        // failure costs a leftover file. Left uncontained it reaches the catch
        // below and marks a regenerated, perfectly usable activity `failed` —
        // hiding it from the detail dashboard, the stat grid, the overview and
        // every rollup — and skips the federated update note as well.
        try {
          // The copy backed an email sent when the activity arrived, so there
          // is nothing to replace it with — and after a privacy change it may
          // show a route the owner has since hidden.
          await deleteEmailMapImage({
            database,
            fitnessFileId,
            mapImageEmailPath: fitnessFile.mapImageEmailPath
          })

          await removeRouteMapAttachmentsAndMedia({
            database,
            accountId: actor.account.id,
            statusId,
            attachmentIds: oldAttachmentIds,
            mediaIds: oldMediaIds
          })

          if (removeRecordedMap) {
            await database.updateFitnessFileActivityData(fitnessFileId, {
              hasMapData: false,
              mapImagePath: null,
              mapImageEmailPath: null,
              mapError: owedUpdateError
            })
          }
        } catch (error) {
          if (removeRecordedMap) {
            // Nothing replaced this map, so a retry re-attempts exactly this
            // removal — and until it succeeds the post is publicly showing the
            // route the owner just hid. Recorded so they are offered one.
            await database
              .updateFitnessFileActivityData(fitnessFileId, {
                mapError: ROUTE_MAP_REMOVAL_ERROR
              })
              .catch((writeError) => {
                logger.error({
                  message: 'Failed to record the route map removal failure',
                  actorId,
                  fitnessFileId,
                  err: toLoggableError(writeError)
                })
              })
          }

          // Always logged; additionally recorded just above when the removal
          // was the point of the run. On the replace path it stays log-only:
          // the new map is stored and attached, so a leftover is not something
          // a retry can remove — it would attach a third. Same split in
          // processFitnessFileJob.
          logger.error({
            message: 'Failed to remove the previous route map',
            actorId,
            fitnessFileId,
            err: toLoggableError(error)
          })
        }

        await database.updateFitnessFileProcessingStatus(
          fitnessFileId,
          'completed'
        )
      } catch (error) {
        const errorMessage = toImportErrorMessage(
          error,
          'Unknown fitness map regeneration error'
        )
        logger.error({
          message: 'Failed to regenerate fitness map for old status',
          actorId,
          fitnessFileId,
          error: errorMessage,
          err: toLoggableError(error)
        })

        await database.updateFitnessFileProcessingStatus(
          fitnessFileId,
          'failed',
          errorMessage
        )

        // The file's own status now carries the diagnostic; leaving a map
        // reason set as well makes the fitness files page report a missing map
        // instead of the failure. Except an owed Update, which the next run must
        // still send.
        try {
          await database.updateFitnessFileActivityData(fitnessFileId, {
            mapError: owedUpdateError
          })
        } catch (writeError) {
          logger.error({
            message: 'Failed to clear the route map reason on a failed file',
            actorId,
            fitnessFileId,
            err: toLoggableError(writeError)
          })
        }
      }
    }

    await Promise.all(
      [...statusesNeedingUpdate].map(([statusId, owed]) =>
        sendRouteMapUpdate({
          database,
          actorId,
          statusId,
          ...owed,
          addedAttachmentIds: newMapAttachmentIds.get(statusId) ?? [],
          removedAttachmentIds: oldMapAttachmentIds.get(statusId),
          messageId: message.id
        })
      )
    )
  }
)
