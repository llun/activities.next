// The name of every migration registered in migrations/index.ts (the file name
// without `.ts`). A plain list, without the modules, so what only needs the
// names (the startup check, through lib/database/migrate/status.ts) does not
// load the migrations or Kysely's Migrator. migrations/index.ts must register
// exactly these: `yarn typecheck` fails when the two disagree.
export const MIGRATION_NAMES = [
  '20261014000000_baseline',
  '20261015000000_add_fitness_file_route_data',
  '20261018170047_add_domains',
  '20261018204230_add_accounts_sign_up_domain',
  '20261020194752_add_idempotency_keys_content_hash',
  '20261020232218_add_domains_identity',
  '20261021052511_add_idempotency_keys_state_changed_at',
  '20261021072844_add_domain_scopes',
  '20261024100037_add_bulk_imports',
  '20261024100100_add_account_archives',
  '20261024131756_add_actor_migrations',
  '20261024160234_add_media_sort_at',
  '20261025141323_add_actor_handles',
  '20261027134549_add_account_imports',
  '20261104133123_add_attachments_is_route_map',
  '20261105034530_add_deleted_attachment_media',
  '20261105072156_add_auth_rate_limits',
  '20261105144958_add_delivery_inbox_failures',
  '20261105174143_add_fitness_settings_training_zones',
  '20261105185059_add_fitness_best_efforts',
  '20261105210627_add_media_subject_taxon_rank',
  '20261106094910_add_remote_signature_schemes',
  '20261106120000_add_bookmark_folders',
  '20261121174116_add_accounts_email_change_code_index',
  '20261123212228_add_bluesky_accounts',
  '20261124004542_add_bluesky_network',
  '20261124060051_add_bluesky_interactions',
  '20261124103009_add_bluesky_crossposts',
  '20261124234607_add_bluesky_pds',
  '20261125105453_add_bluesky_pds_accounts',
  '20261128081836_add_bluesky_crosspost_did',
  '20261128101143_add_bluesky_hosting_policy',
  '20261128133000_add_bluesky_bare_handle_actor',
  '20261128150000_add_pds_pending_accounts',
  '20261128160000_add_pds_app_passwords_and_sessions',
  '20261128200000_add_bluesky_client_sign_in',
  '20261129002420_add_bluesky_profile_merges',
  '20261129020255_migrate_hosted_bluesky_ownership',
  '20261129035547_add_bluesky_record_tombstones',
  '20261130140638_add_account_birth_date',
  '20261130223002_add_fitness_planned_routes',
  '20261201222837_pds_session_refresh_tokens',
  '20261203182229_add_pds_backlinks',
  '20261205085540_add_status_bluesky_labels',
  '20261206120000_add_pds_oauth'
] as const

export type MigrationName = (typeof MIGRATION_NAMES)[number]
