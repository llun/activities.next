import type {
  MigrationModule,
  MigrationRegistry
} from '@/lib/database/migrate/types'

import * as baseline from './20261014000000_baseline'
import * as addFitnessFileRouteData from './20261015000000_add_fitness_file_route_data'
import * as addDomains from './20261018170047_add_domains'
import * as addAccountsSignUpDomain from './20261018204230_add_accounts_sign_up_domain'
import * as addIdempotencyKeysContentHash from './20261020194752_add_idempotency_keys_content_hash'
import * as addDomainsIdentity from './20261020232218_add_domains_identity'
import * as addIdempotencyKeysStateChangedAt from './20261021052511_add_idempotency_keys_state_changed_at'
import * as addDomainScopes from './20261021072844_add_domain_scopes'
import * as addBulkImports from './20261024100037_add_bulk_imports'
import * as addAccountArchives from './20261024100100_add_account_archives'
import * as addActorMigrations from './20261024131756_add_actor_migrations'
import * as addMediaSortAt from './20261024160234_add_media_sort_at'
import * as addActorHandles from './20261025141323_add_actor_handles'
import * as addAccountImports from './20261027134549_add_account_imports'
import * as addAttachmentsIsRouteMap from './20261104133123_add_attachments_is_route_map'
import * as addDeletedAttachmentMedia from './20261105034530_add_deleted_attachment_media'
import * as addAuthRateLimits from './20261105072156_add_auth_rate_limits'
import * as addDeliveryInboxFailures from './20261105144958_add_delivery_inbox_failures'
import * as addFitnessSettingsTrainingZones from './20261105174143_add_fitness_settings_training_zones'
import * as addFitnessBestEfforts from './20261105185059_add_fitness_best_efforts'
import * as addMediaSubjectTaxonRank from './20261105210627_add_media_subject_taxon_rank'
import * as addRemoteSignatureSchemes from './20261106094910_add_remote_signature_schemes'
import * as addBookmarkFolders from './20261106120000_add_bookmark_folders'
import * as addAccountsEmailChangeCodeIndex from './20261121174116_add_accounts_email_change_code_index'
import * as addBlueskyAccounts from './20261123212228_add_bluesky_accounts'
import * as addBlueskyNetwork from './20261124004542_add_bluesky_network'
import * as addBlueskyInteractions from './20261124060051_add_bluesky_interactions'
import * as addBlueskyCrossposts from './20261124103009_add_bluesky_crossposts'
import * as addBlueskyPds from './20261124234607_add_bluesky_pds'
import * as addBlueskyPdsAccounts from './20261125105453_add_bluesky_pds_accounts'
import * as addBlueskyCrosspostDid from './20261128081836_add_bluesky_crosspost_did'
import * as addBlueskyHostingPolicy from './20261128101143_add_bluesky_hosting_policy'
import * as addBlueskyBareHandleActor from './20261128133000_add_bluesky_bare_handle_actor'
import * as addPdsPendingAccounts from './20261128150000_add_pds_pending_accounts'
import * as addPdsAppPasswordsAndSessions from './20261128160000_add_pds_app_passwords_and_sessions'
import * as addBlueskyClientSignIn from './20261128200000_add_bluesky_client_sign_in'
import * as addBlueskyProfileMerges from './20261129002420_add_bluesky_profile_merges'
import * as migrateHostedBlueskyOwnership from './20261129020255_migrate_hosted_bluesky_ownership'
import * as addBlueskyRecordTombstones from './20261129035547_add_bluesky_record_tombstones'
import * as addAccountBirthDate from './20261130140638_add_account_birth_date'
import * as addFitnessPlannedRoutes from './20261130223002_add_fitness_planned_routes'
import * as pdsSessionRefreshTokens from './20261201222837_pds_session_refresh_tokens'
import * as addPdsBacklinks from './20261203182229_add_pds_backlinks'
import * as addStatusBlueskyLabels from './20261205085540_add_status_bluesky_labels'
import * as addPdsOauth from './20261206120000_add_pds_oauth'
import * as addBlueskyReplyWrites from './20261207200000_add_bluesky_reply_writes'
import * as addBlueskyPostEdits from './20261216100154_add_bluesky_post_edits'
import * as addFitnessTrainingLoad from './20261218100000_add_fitness_training_load'
import * as addBlueskyHomeOpenedAt from './20261218140000_add_bluesky_home_opened_at'
import * as addFitnessThresholdHistorySource from './20261218150000_add_fitness_threshold_history_source'
import * as addFitnessSettingsCaptionAverages from './20261218160000_add_fitness_settings_caption_averages'
import * as addLinkPreviewFediverseCreator from './20261218170000_add_link_preview_fediverse_creator'
import * as dropRetiredTables from './20261219080000_drop_retired_tables'
import * as addGalleryGearClockOffset from './20261219122750_add_gallery_gear_clock_offset'
import * as addFitnessRouteHeatmapPyramidVariants from './20261219213029_add_fitness_route_heatmap_pyramid_variants'
import * as addPdsSpaces from './20261220210253_add_pds_spaces'
import * as addPdsSpaceHosting from './20261222141111_add_pds_space_hosting'
import * as addBilling from './20261223090856_add_billing'
import * as addContentChecks from './20261223100500_add_content_checks'
import * as addDomainContactAndSender from './20261223130000_add_domain_contact_and_sender'
import * as addDomainSignUpLimit from './20261223132500_add_domain_sign_up_limit'
import * as addExtraStorage from './20261223203752_add_extra_storage'
import type { MigrationName } from './names'

// Every migration, registered by name (the file name without `.ts`). `yarn
// migrate` runs them in name order through Kysely's Migrator
// (lib/database/migrate/runner.ts). A static list rather than a directory
// read, so the migrations are type-checked and bundled like any other module.
// `yarn migrate:make <name>` writes a new file; add it here and its name to
// migrations/names.ts (the `satisfies` below fails the typecheck until both
// list the same names).
export const migrations: MigrationRegistry = {
  '20261014000000_baseline': baseline,
  '20261015000000_add_fitness_file_route_data': addFitnessFileRouteData,
  '20261018170047_add_domains': addDomains,
  '20261018204230_add_accounts_sign_up_domain': addAccountsSignUpDomain,
  '20261020194752_add_idempotency_keys_content_hash':
    addIdempotencyKeysContentHash,
  '20261020232218_add_domains_identity': addDomainsIdentity,
  '20261021052511_add_idempotency_keys_state_changed_at':
    addIdempotencyKeysStateChangedAt,
  '20261021072844_add_domain_scopes': addDomainScopes,
  '20261024100037_add_bulk_imports': addBulkImports,
  '20261024100100_add_account_archives': addAccountArchives,
  '20261024131756_add_actor_migrations': addActorMigrations,
  '20261024160234_add_media_sort_at': addMediaSortAt,
  '20261025141323_add_actor_handles': addActorHandles,
  '20261027134549_add_account_imports': addAccountImports,
  '20261104133123_add_attachments_is_route_map': addAttachmentsIsRouteMap,
  '20261105034530_add_deleted_attachment_media': addDeletedAttachmentMedia,
  '20261105072156_add_auth_rate_limits': addAuthRateLimits,
  '20261105144958_add_delivery_inbox_failures': addDeliveryInboxFailures,
  '20261105174143_add_fitness_settings_training_zones':
    addFitnessSettingsTrainingZones,
  '20261105185059_add_fitness_best_efforts': addFitnessBestEfforts,
  '20261105210627_add_media_subject_taxon_rank': addMediaSubjectTaxonRank,
  '20261106094910_add_remote_signature_schemes': addRemoteSignatureSchemes,
  '20261106120000_add_bookmark_folders': addBookmarkFolders,
  '20261121174116_add_accounts_email_change_code_index':
    addAccountsEmailChangeCodeIndex,
  '20261123212228_add_bluesky_accounts': addBlueskyAccounts,
  '20261124004542_add_bluesky_network': addBlueskyNetwork,
  '20261124060051_add_bluesky_interactions': addBlueskyInteractions,
  '20261124103009_add_bluesky_crossposts': addBlueskyCrossposts,
  '20261124234607_add_bluesky_pds': addBlueskyPds,
  '20261125105453_add_bluesky_pds_accounts': addBlueskyPdsAccounts,
  '20261128081836_add_bluesky_crosspost_did': addBlueskyCrosspostDid,
  '20261128101143_add_bluesky_hosting_policy': addBlueskyHostingPolicy,
  '20261128133000_add_bluesky_bare_handle_actor': addBlueskyBareHandleActor,
  '20261128150000_add_pds_pending_accounts': addPdsPendingAccounts,
  '20261128160000_add_pds_app_passwords_and_sessions':
    addPdsAppPasswordsAndSessions,
  '20261128200000_add_bluesky_client_sign_in': addBlueskyClientSignIn,
  '20261129002420_add_bluesky_profile_merges': addBlueskyProfileMerges,
  '20261129020255_migrate_hosted_bluesky_ownership':
    migrateHostedBlueskyOwnership,
  '20261129035547_add_bluesky_record_tombstones': addBlueskyRecordTombstones,
  '20261130140638_add_account_birth_date': addAccountBirthDate,
  '20261130223002_add_fitness_planned_routes': addFitnessPlannedRoutes,
  '20261201222837_pds_session_refresh_tokens': pdsSessionRefreshTokens,
  '20261203182229_add_pds_backlinks': addPdsBacklinks,
  '20261205085540_add_status_bluesky_labels': addStatusBlueskyLabels,
  '20261206120000_add_pds_oauth': addPdsOauth,
  '20261207200000_add_bluesky_reply_writes': addBlueskyReplyWrites,
  '20261216100154_add_bluesky_post_edits': addBlueskyPostEdits,
  '20261218100000_add_fitness_training_load': addFitnessTrainingLoad,
  '20261218140000_add_bluesky_home_opened_at': addBlueskyHomeOpenedAt,
  '20261218150000_add_fitness_threshold_history_source':
    addFitnessThresholdHistorySource,
  '20261218160000_add_fitness_settings_caption_averages':
    addFitnessSettingsCaptionAverages,
  '20261218170000_add_link_preview_fediverse_creator':
    addLinkPreviewFediverseCreator,
  '20261219080000_drop_retired_tables': dropRetiredTables,
  '20261219122750_add_gallery_gear_clock_offset': addGalleryGearClockOffset,
  '20261219213029_add_fitness_route_heatmap_pyramid_variants':
    addFitnessRouteHeatmapPyramidVariants,
  '20261220210253_add_pds_spaces': addPdsSpaces,
  '20261222141111_add_pds_space_hosting': addPdsSpaceHosting,
  '20261223090856_add_billing': addBilling,
  '20261223100500_add_content_checks': addContentChecks,
  '20261223130000_add_domain_contact_and_sender': addDomainContactAndSender,
  '20261223132500_add_domain_sign_up_limit': addDomainSignUpLimit,
  '20261223203752_add_extra_storage': addExtraStorage
} satisfies Record<MigrationName, MigrationModule>
