import { JobHandle } from '@/lib/services/queue/type'

import { bulkImportJob } from './bulkImportJob'
import { createAnnounceJob } from './createAnnounceJob'
import { createNoteJob } from './createNoteJob'
import { createPollJob } from './createPollJob'
import { createPollVoteJob } from './createPollVoteJob'
import { createRelayAnnounceJob } from './createRelayAnnounceJob'
import { crosspostBlueskyJob } from './crosspostBlueskyJob'
import { deleteActorJob } from './deleteActorJob'
import { deleteBlueskyCrosspostJob } from './deleteBlueskyCrosspostJob'
import { deleteObjectJob } from './deleteObjectJob'
import { deleteUnusedUploadJob } from './deleteUnusedUploadJob'
import { deliverActivityJob } from './deliverActivityJob'
import { deliverSpaceNoticesJob } from './deliverSpaceNoticesJob'
import { deliverSpaceUpdateJob } from './deliverSpaceUpdateJob'
import { editBlueskyPostJob } from './editBlueskyPostJob'
import { embedSearchDocumentsJob } from './embedSearchDocumentsJob'
import { emojiReactionJob } from './emojiReactionJob'
import { exportAccountArchiveJob } from './exportAccountArchiveJob'
import { fetchLinkPreviewJob } from './fetchLinkPreviewJob'
import { fetchRemoteStatusJob } from './fetchRemoteStatusJob'
import { fillBlueskyPostVersionsJob } from './fillBlueskyPostVersionsJob'
import { followTimelineBackfillJob } from './followTimelineBackfillJob'
import { forwardActivityJob } from './forwardActivityJob'
import { generateFitnessRouteHeatmapJob } from './generateFitnessRouteHeatmapJob'
import { handleQuoteRequestJob } from './handleQuoteRequestJob'
import { importAccountArchiveJob } from './importAccountArchiveJob'
import { importFitnessFilesJob } from './importFitnessFilesJob'
import { importStravaActivityJob } from './importStravaActivityJob'
import { importStravaArchiveJob } from './importStravaArchiveJob'
import { importWahooActivityJob } from './importWahooActivityJob'
import { importWahooHistoryJob } from './importWahooHistoryJob'
import { likeJob } from './likeJob'
import { moveActorJob } from './moveActorJob'
import { moveFollowerJob } from './moveFollowerJob'
import { moveRelationshipsJob } from './moveRelationshipsJob'
import {
  BULK_IMPORT_JOB_NAME,
  CREATE_ANNOUNCE_JOB_NAME,
  CREATE_NOTE_JOB_NAME,
  CREATE_POLL_JOB_NAME,
  CREATE_POLL_VOTE_JOB_NAME,
  CROSSPOST_BLUESKY_JOB_NAME,
  DELETE_ACTOR_JOB_NAME,
  DELETE_BLUESKY_CROSSPOST_JOB_NAME,
  DELETE_OBJECT_JOB_NAME,
  DELETE_UNUSED_UPLOAD_JOB_NAME,
  DELIVER_ACTIVITY_JOB_NAME,
  DELIVER_SPACE_NOTICES_JOB_NAME,
  DELIVER_SPACE_UPDATE_JOB_NAME,
  EDIT_BLUESKY_POST_JOB_NAME,
  EMBED_SEARCH_DOCUMENTS_JOB_NAME,
  EMOJI_REACTION_JOB_NAME,
  EXPORT_ACCOUNT_ARCHIVE_JOB_NAME,
  FETCH_LINK_PREVIEW_JOB_NAME,
  FETCH_REMOTE_STATUS_JOB_NAME,
  FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
  FOLLOW_TIMELINE_BACKFILL_JOB_NAME,
  FORWARD_ACTIVITY_JOB_NAME,
  GENERATE_FITNESS_HEATMAP_JOB_NAME,
  GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
  HANDLE_QUOTE_REQUEST_JOB_NAME,
  IMPORT_ACCOUNT_ARCHIVE_JOB_NAME,
  IMPORT_FITNESS_FILES_JOB_NAME,
  IMPORT_STRAVA_ACTIVITY_JOB_NAME,
  IMPORT_STRAVA_ARCHIVE_JOB_NAME,
  IMPORT_WAHOO_ACTIVITY_JOB_NAME,
  IMPORT_WAHOO_HISTORY_JOB_NAME,
  LIKE_JOB_NAME,
  MOVE_ACTOR_JOB_NAME,
  MOVE_FOLLOWER_JOB_NAME,
  MOVE_RELATIONSHIPS_JOB_NAME,
  NOTIFY_POLL_ENDED_JOB_NAME,
  NOTIFY_POST_ALERT_JOB_NAME,
  NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
  POST_BLUESKY_REPLY_JOB_NAME,
  PROCESS_FITNESS_FILE_JOB_NAME,
  PROCESS_FORWARDED_ACTIVITY_JOB_NAME,
  PROCESS_HELD_POST_JOB_NAME,
  PUBLISH_SCHEDULED_STATUS_JOB_NAME,
  RECEIVE_FLAG_JOB_NAME,
  RECHECK_POST_JOB_NAME,
  RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME,
  REGENERATE_FITNESS_MAPS_JOB_NAME,
  RELAY_ANNOUNCE_JOB_NAME,
  RENAME_STATUS_URLS_JOB_NAME,
  RESOLVE_MEDIA_PLACE_JOB_NAME,
  RESOLVE_MEDIA_SUBJECT_JOB_NAME,
  RUN_MAINTENANCE_SWEEP_JOB_NAME,
  SEND_ANNOUNCE_JOB_NAME,
  SEND_BLOCK_JOB_NAME,
  SEND_BLUESKY_REPORT_JOB_NAME,
  SEND_DELETE_NOTE_JOB_NAME,
  SEND_FEATURED_STATUS_JOB_NAME,
  SEND_FLAG_JOB_NAME,
  SEND_MOVE_JOB_NAME,
  SEND_NOTE_JOB_NAME,
  SEND_QUOTE_ACCEPT_JOB_NAME,
  SEND_QUOTE_REJECT_JOB_NAME,
  SEND_QUOTE_REQUEST_JOB_NAME,
  SEND_QUOTE_REVOKE_JOB_NAME,
  SEND_UNBLOCK_JOB_NAME,
  SEND_UNDO_ANNOUNCE_JOB_NAME,
  SEND_UNDO_FOLLOW_JOB_NAME,
  SEND_UPDATE_ACTOR_JOB_NAME,
  SEND_UPDATE_NOTE_JOB_NAME,
  SYNCHRONIZE_FOLLOWERS_JOB_NAME,
  SYNC_BLUESKY_HOME_JOB_NAME,
  SYNC_BLUESKY_POSTGATE_JOB_NAME,
  SYNC_BLUESKY_RELATION_JOB_NAME,
  SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME,
  UPDATE_ACTOR_JOB_NAME,
  UPDATE_NOTE_JOB_NAME,
  UPDATE_POLL_JOB_NAME,
  VERIFY_PROFILE_LINKS_JOB_NAME
} from './names'
import { notifyPollEndedJob } from './notifyPollEndedJob'
import { notifyPostAlertJob } from './notifyPostAlertJob'
import { notifySpaceRepoUpdateJob } from './notifySpaceRepoUpdateJob'
import { postBlueskyReplyJob } from './postBlueskyReplyJob'
import { processFitnessFileJob } from './processFitnessFileJob'
import { processForwardedActivityJob } from './processForwardedActivityJob'
import { processHeldPostJob } from './processHeldPostJob'
import { publishScheduledStatusJob } from './publishScheduledStatusJob'
import { receiveFlagJob } from './receiveFlagJob'
import { recheckPostJob } from './recheckPostJob'
import { recheckStravaActivityPhotosJob } from './recheckStravaActivityPhotosJob'
import { regenerateFitnessMapsJob } from './regenerateFitnessMapsJob'
import { renameStatusUrlsJob } from './renameStatusUrlsJob'
import { resolveMediaPlaceJob } from './resolveMediaPlaceJob'
import { resolveMediaSubjectJob } from './resolveMediaSubjectJob'
import { runMaintenanceSweepJob } from './runMaintenanceSweepJob'
import { sendAnnounceJob } from './sendAnnounceJob'
import { sendBlockJob } from './sendBlockJob'
import { sendBlueskyReportJob } from './sendBlueskyReportJob'
import { sendDeleteNoteJob } from './sendDeleteNoteJob'
import { sendFeaturedStatusJob } from './sendFeaturedStatusJob'
import { sendFlagJob } from './sendFlagJob'
import { sendMoveJob } from './sendMoveJob'
import { sendNoteJob } from './sendNoteJob'
import { sendQuoteAcceptJob } from './sendQuoteAcceptJob'
import { sendQuoteRejectJob } from './sendQuoteRejectJob'
import { sendQuoteRequestJob } from './sendQuoteRequestJob'
import { sendQuoteRevokeJob } from './sendQuoteRevokeJob'
import { sendUnblockJob } from './sendUnblockJob'
import { sendUndoAnnounceJob } from './sendUndoAnnounceJob'
import { sendUndoFollowJob } from './sendUndoFollowJob'
import { sendUpdateActorJob } from './sendUpdateActorJob'
import { sendUpdateNoteJob } from './sendUpdateNoteJob'
import { syncBlueskyHomeJob } from './syncBlueskyHomeJob'
import { syncBlueskyPostgateJob } from './syncBlueskyPostgateJob'
import { syncBlueskyRelationJob } from './syncBlueskyRelationJob'
import { syncHostedBlueskyProfileJob } from './syncHostedBlueskyProfileJob'
import { synchronizeFollowersJob } from './synchronizeFollowersJob'
import { updateActorJob } from './updateActorJob'
import { updateNoteJob } from './updateNoteJob'
import { updatePollJob } from './updatePollJob'
import { verifyProfileLinksJob } from './verifyProfileLinksJob'

// Re-export JobHandle for external use
export type { JobHandle }

export const JOBS: Record<string, JobHandle> = {
  get [CREATE_NOTE_JOB_NAME]() {
    return createNoteJob
  },
  get [UPDATE_NOTE_JOB_NAME]() {
    return updateNoteJob
  },
  get [CREATE_ANNOUNCE_JOB_NAME]() {
    return createAnnounceJob
  },
  get [RELAY_ANNOUNCE_JOB_NAME]() {
    return createRelayAnnounceJob
  },
  get [CREATE_POLL_JOB_NAME]() {
    return createPollJob
  },
  get [CREATE_POLL_VOTE_JOB_NAME]() {
    return createPollVoteJob
  },
  get [UPDATE_POLL_JOB_NAME]() {
    return updatePollJob
  },
  get [DELETE_OBJECT_JOB_NAME]() {
    return deleteObjectJob
  },
  get [DELETE_ACTOR_JOB_NAME]() {
    return deleteActorJob
  },
  get [SEND_ANNOUNCE_JOB_NAME]() {
    return sendAnnounceJob
  },
  get [SEND_BLOCK_JOB_NAME]() {
    return sendBlockJob
  },
  get [GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME]() {
    return generateFitnessRouteHeatmapJob
  },
  get [GENERATE_FITNESS_HEATMAP_JOB_NAME]() {
    return generateFitnessRouteHeatmapJob
  },
  get [PROCESS_FITNESS_FILE_JOB_NAME]() {
    return processFitnessFileJob
  },
  get [PROCESS_FORWARDED_ACTIVITY_JOB_NAME]() {
    return processForwardedActivityJob
  },
  get [REGENERATE_FITNESS_MAPS_JOB_NAME]() {
    return regenerateFitnessMapsJob
  },
  get [IMPORT_FITNESS_FILES_JOB_NAME]() {
    return importFitnessFilesJob
  },
  get [IMPORT_STRAVA_ACTIVITY_JOB_NAME]() {
    return importStravaActivityJob
  },
  get [RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME]() {
    return recheckStravaActivityPhotosJob
  },
  get [EXPORT_ACCOUNT_ARCHIVE_JOB_NAME]() {
    return exportAccountArchiveJob
  },
  get [IMPORT_ACCOUNT_ARCHIVE_JOB_NAME]() {
    return importAccountArchiveJob
  },
  get [IMPORT_STRAVA_ARCHIVE_JOB_NAME]() {
    return importStravaArchiveJob
  },
  get [IMPORT_WAHOO_ACTIVITY_JOB_NAME]() {
    return importWahooActivityJob
  },
  get [IMPORT_WAHOO_HISTORY_JOB_NAME]() {
    return importWahooHistoryJob
  },
  get [SEND_MOVE_JOB_NAME]() {
    return sendMoveJob
  },
  get [SEND_NOTE_JOB_NAME]() {
    return sendNoteJob
  },
  get [SEND_QUOTE_REQUEST_JOB_NAME]() {
    return sendQuoteRequestJob
  },
  get [SEND_QUOTE_ACCEPT_JOB_NAME]() {
    return sendQuoteAcceptJob
  },
  get [SEND_QUOTE_REJECT_JOB_NAME]() {
    return sendQuoteRejectJob
  },
  get [SEND_QUOTE_REVOKE_JOB_NAME]() {
    return sendQuoteRevokeJob
  },
  get [HANDLE_QUOTE_REQUEST_JOB_NAME]() {
    return handleQuoteRequestJob
  },
  get [SEND_UPDATE_NOTE_JOB_NAME]() {
    return sendUpdateNoteJob
  },
  get [SEND_UPDATE_ACTOR_JOB_NAME]() {
    return sendUpdateActorJob
  },
  get [SEND_FEATURED_STATUS_JOB_NAME]() {
    return sendFeaturedStatusJob
  },
  get [MOVE_ACTOR_JOB_NAME]() {
    return moveActorJob
  },
  get [MOVE_FOLLOWER_JOB_NAME]() {
    return moveFollowerJob
  },
  get [MOVE_RELATIONSHIPS_JOB_NAME]() {
    return moveRelationshipsJob
  },
  get [BULK_IMPORT_JOB_NAME]() {
    return bulkImportJob
  },
  get [UPDATE_ACTOR_JOB_NAME]() {
    return updateActorJob
  },
  get [VERIFY_PROFILE_LINKS_JOB_NAME]() {
    return verifyProfileLinksJob
  },
  get [SEND_DELETE_NOTE_JOB_NAME]() {
    return sendDeleteNoteJob
  },
  get [SEND_UNDO_ANNOUNCE_JOB_NAME]() {
    return sendUndoAnnounceJob
  },
  get [SEND_UNDO_FOLLOW_JOB_NAME]() {
    return sendUndoFollowJob
  },
  get [SEND_UNBLOCK_JOB_NAME]() {
    return sendUnblockJob
  },
  get [SEND_FLAG_JOB_NAME]() {
    return sendFlagJob
  },
  get [FETCH_REMOTE_STATUS_JOB_NAME]() {
    return fetchRemoteStatusJob
  },
  get [FOLLOW_TIMELINE_BACKFILL_JOB_NAME]() {
    return followTimelineBackfillJob
  },
  get [PROCESS_HELD_POST_JOB_NAME]() {
    return processHeldPostJob
  },
  get [DELETE_UNUSED_UPLOAD_JOB_NAME]() {
    return deleteUnusedUploadJob
  },
  get [RECHECK_POST_JOB_NAME]() {
    return recheckPostJob
  },
  get [PUBLISH_SCHEDULED_STATUS_JOB_NAME]() {
    return publishScheduledStatusJob
  },
  get [LIKE_JOB_NAME]() {
    return likeJob
  },
  get [RECEIVE_FLAG_JOB_NAME]() {
    return receiveFlagJob
  },
  get [EMOJI_REACTION_JOB_NAME]() {
    return emojiReactionJob
  },
  get [FETCH_LINK_PREVIEW_JOB_NAME]() {
    return fetchLinkPreviewJob
  },
  get [FORWARD_ACTIVITY_JOB_NAME]() {
    return forwardActivityJob
  },
  get [DELIVER_ACTIVITY_JOB_NAME]() {
    return deliverActivityJob
  },
  get [SYNCHRONIZE_FOLLOWERS_JOB_NAME]() {
    return synchronizeFollowersJob
  },
  get [RESOLVE_MEDIA_SUBJECT_JOB_NAME]() {
    return resolveMediaSubjectJob
  },
  get [RESOLVE_MEDIA_PLACE_JOB_NAME]() {
    return resolveMediaPlaceJob
  },
  get [RENAME_STATUS_URLS_JOB_NAME]() {
    return renameStatusUrlsJob
  },
  get [EMBED_SEARCH_DOCUMENTS_JOB_NAME]() {
    return embedSearchDocumentsJob
  },
  get [SYNC_BLUESKY_HOME_JOB_NAME]() {
    return syncBlueskyHomeJob
  },
  get [CROSSPOST_BLUESKY_JOB_NAME]() {
    return crosspostBlueskyJob
  },
  get [POST_BLUESKY_REPLY_JOB_NAME]() {
    return postBlueskyReplyJob
  },
  get [EDIT_BLUESKY_POST_JOB_NAME]() {
    return editBlueskyPostJob
  },
  get [FILL_BLUESKY_POST_VERSIONS_JOB_NAME]() {
    return fillBlueskyPostVersionsJob
  },
  get [SYNC_BLUESKY_POSTGATE_JOB_NAME]() {
    return syncBlueskyPostgateJob
  },
  get [SYNC_BLUESKY_RELATION_JOB_NAME]() {
    return syncBlueskyRelationJob
  },
  get [SEND_BLUESKY_REPORT_JOB_NAME]() {
    return sendBlueskyReportJob
  },
  get [DELETE_BLUESKY_CROSSPOST_JOB_NAME]() {
    return deleteBlueskyCrosspostJob
  },
  get [SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME]() {
    return syncHostedBlueskyProfileJob
  },
  get [NOTIFY_SPACE_REPO_UPDATE_JOB_NAME]() {
    return notifySpaceRepoUpdateJob
  },
  get [DELIVER_SPACE_UPDATE_JOB_NAME]() {
    return deliverSpaceUpdateJob
  },
  get [DELIVER_SPACE_NOTICES_JOB_NAME]() {
    return deliverSpaceNoticesJob
  },
  get [RUN_MAINTENANCE_SWEEP_JOB_NAME]() {
    return runMaintenanceSweepJob
  },
  get [NOTIFY_POLL_ENDED_JOB_NAME]() {
    return notifyPollEndedJob
  },
  get [NOTIFY_POST_ALERT_JOB_NAME]() {
    return notifyPostAlertJob
  }
}
