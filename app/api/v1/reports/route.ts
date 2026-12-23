import { z } from 'zod'

import { SEND_FLAG_JOB_NAME } from '@/lib/jobs/names'
import { enqueueBlueskyReport } from '@/lib/services/bluesky/moderation'
import { getRulesForHost } from '@/lib/services/domains/domainAudience'
import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import { OAuthGuard } from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import {
  resolveActorIdParam,
  resolveStatusIdParams
} from '@/lib/services/mastodon/resolveClientId'
import { notifyAdminReport } from '@/lib/services/notifications/notifyAdminReport'
import { getQueue } from '@/lib/services/queue'
import { serializeReportEntity } from '@/lib/services/reports/serializeReportEntity'
import { ReportCategory, Scope } from '@/lib/types/database/operations'
import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_404,
  ERROR_422,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'
import { Booleanish } from '@/lib/utils/zodBooleanish'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

// Upper bound on how many statuses a single report may cite. Mastodon does not
// document a cap; this matches the other batch ceilings in the API surface
// (MAX_BATCH_STATUSES). An over-cap body fails
// safeParse, which this route already answers with a 422. Exported so the
// route test can exercise the cap.
export const MAX_REPORT_STATUS_IDS = 100

const CreateReportBody = z.object({
  account_id: z.string().min(1),
  status_ids: z
    .union([
      z.array(z.string().min(1)).max(MAX_REPORT_STATUS_IDS),
      z.string().min(1)
    ])
    .optional(),
  comment: z.string().max(1000).optional(),
  forward: Booleanish.optional(),
  // A Bluesky account: send the report to Bluesky's moderators from the
  // reporter's linked account. Not `forward`, whose copy is anonymous: a
  // Bluesky report names the reporter, so only a client that says so asks.
  forward_to_bluesky: Booleanish.optional(),
  category: ReportCategory.optional(),
  rule_ids: z.union([z.array(z.string().min(1)), z.string().min(1)]).optional()
})

const toArray = (value: string[] | string | undefined): string[] => {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

const collectStrings = (values: unknown[]): string[] =>
  values.filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )

// Build the report object from a form/multipart source. status_ids and rule_ids
// arrive as bracket arrays (status_ids[]=…); everything else is scalar. The Zod
// schema then coerces (forward via Booleanish, category via the enum).
const buildFormReport = (
  get: (name: string) => unknown,
  getAll: (name: string) => unknown[]
) => {
  const scalar = (name: string) => {
    const value = get(name)
    return typeof value === 'string' ? value : undefined
  }
  const statusIds = collectStrings(getAll('status_ids[]'))
  const ruleIds = collectStrings(getAll('rule_ids[]'))
  return {
    account_id: scalar('account_id'),
    status_ids: statusIds.length > 0 ? statusIds : scalar('status_ids'),
    comment: scalar('comment'),
    forward: scalar('forward'),
    forward_to_bluesky: scalar('forward_to_bluesky'),
    category: scalar('category'),
    rule_ids: ruleIds.length > 0 ? ruleIds : scalar('rule_ids')
  }
}

// Accepts JSON, urlencoded, and multipart report bodies.
const parseReportBody = async (req: Request): Promise<unknown> => {
  const contentType = req.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(await req.text())
    return buildFormReport(
      (name) => params.get(name),
      (name) => params.getAll(name)
    )
  }
  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData()
    return buildFormReport(
      (name) => form.get(name),
      (name) => form.getAll(name)
    )
  }
  return req.json()
}

// https://docs.joinmastodon.org/methods/reports/#post
export const POST = traceApiRoute(
  'createReport',
  OAuthGuard(
    [Scope.enum['write:reports']],
    async (req, { database, currentActor }) => {
      const json = await parseReportBody(req).catch(() => null)
      const parsed = CreateReportBody.safeParse(json)
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_422,
          responseStatusCode: 422
        })
      }

      const targetActorId = await resolveActorIdParam(
        database,
        parsed.data.account_id
      )
      const targetAccount = await database.getMastodonActorFromId({
        id: targetActorId,
        signedIn: true
      })
      if (!targetAccount) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_404,
          responseStatusCode: 404
        })
      }

      // One batched publicId lookup for the whole list, not one per id.
      const statusIds = await resolveStatusIdParams(
        database,
        toArray(parsed.data.status_ids)
      )
      const ruleIds = toArray(parsed.data.rule_ids)

      // A report may only cite the rules visible on the host it is filed from:
      // the server rules and that domain's own. Another domain's rule id is as
      // unknown here as one that never existed (the admin report update
      // answers an unknown rule the same way).
      if (ruleIds.length > 0) {
        // Refresh first: `headerHost` trusts the visited host from the snapshot.
        await ensureServedDomainsFresh()
        const visibleRuleIds = new Set(
          (await getRulesForHost(database, headerHost(req.headers))).map(
            (rule) => rule.id
          )
        )
        if (ruleIds.some((ruleId) => !visibleRuleIds.has(ruleId))) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: {
              error:
                'Validation failed: Rule ids does not reference valid rules'
            },
            responseStatusCode: 422
          })
        }
      }

      // A Bluesky account has no server to send an anonymous copy to: only an
      // explicit `forward_to_bluesky` sends it on, and `forward` records that.
      const forward = isBlueskyId(targetActorId)
        ? (parsed.data.forward_to_bluesky ?? false)
        : (parsed.data.forward ?? false)

      // The report keeps the reported profile's domain (the host of its actor
      // id; `createReport` derives it), so the admin queue can filter by it.
      const report = await database.createReport({
        actorId: currentActor.id,
        targetActorId,
        // Citing rules makes it a violation report (Mastodon's ReportService).
        category: ruleIds.length > 0 ? 'violation' : parsed.data.category,
        comment: parsed.data.comment ?? '',
        forward,
        statusIds,
        ruleIds
      })
      // The admins hear of it (Mastodon's admin.report). Never throws.
      await notifyAdminReport({ database, report })

      // forward=true federates a Flag to the reported actor's origin inbox so
      // the remote instance can review it. Signed by the headless instance
      // actor (not the reporter) for anonymity; fire-and-forget like the block
      // route's queue usage.
      // A Bluesky account has no ActivityPub inbox: its report goes to
      // Bluesky's moderators from the reporter's linked account instead
      // (only with `forward_to_bluesky`, above).
      if (report.forward && isBlueskyId(targetActorId)) {
        await enqueueBlueskyReport(database, report.id, currentActor.id)
      } else if (report.forward) {
        getQueue()
          .publish({
            id: getHashFromString(`flag:${report.id}`),
            name: SEND_FLAG_JOB_NAME,
            signingDomain: currentActor.domain,
            data: {
              reportId: report.id,
              targetActorId,
              statusIds: report.statusIds.filter(
                (id) => !isBlueskyId(id) && !isBlueskyHostUrl(id)
              ),
              content: report.comment
            }
          })
          .catch((error) => {
            logger.warn({
              message: 'Failed to queue report federation',
              actorId: currentActor.id,
              targetActorId,
              error
            })
          })
      }

      const statusPublicIds = await database.getStatusPublicIds({
        statusIds: report.statusIds
      })
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: serializeReportEntity({ report, targetAccount, statusPublicIds })
      })
    }
  )
)
