import { AccountArchiveDatabase } from '@/lib/database/domains/accountArchive/types'
import { AccountExportDatabase } from '@/lib/database/domains/accountExport/types'
import { AccountImportDatabase } from '@/lib/database/domains/accountImport/types'
import { ActorHandleDatabase } from '@/lib/database/domains/actorHandle/types'
import { ActorMigrationDatabase } from '@/lib/database/domains/actorMigration/types'
import { BillingDatabase } from '@/lib/database/domains/billing/types'
import { BlueskyDatabase } from '@/lib/database/domains/bluesky/types'
import { BlueskyAccountDatabase } from '@/lib/database/domains/blueskyAccount/types'
import { BulkImportDatabase } from '@/lib/database/domains/bulkImport/types'
import { ContentCheckDatabase } from '@/lib/database/domains/contentCheck/types'
import { DeliveryInboxesDatabase } from '@/lib/database/domains/deliveryInboxes/types'
import { FitnessBestEffortDatabase } from '@/lib/database/domains/fitnessBestEffort/types'
import { FitnessFileDatabase } from '@/lib/database/domains/fitnessFile/types'
import { FitnessFileRouteDatabase } from '@/lib/database/domains/fitnessFileRoute/types'
import { FitnessFileRouteDataDatabase } from '@/lib/database/domains/fitnessFileRouteData/types'
import { FitnessGearDatabase } from '@/lib/database/domains/fitnessGear/types'
import { FitnessPlannedRouteDatabase } from '@/lib/database/domains/fitnessPlannedRoute/types'
import { FitnessRouteHeatmapDatabase } from '@/lib/database/domains/fitnessRouteHeatmap/types'
import { FitnessRouteHeatmapTileDatabase } from '@/lib/database/domains/fitnessRouteHeatmapTile/types'
import { FitnessSettingsDatabase } from '@/lib/database/domains/fitnessSettings/types'
import { FitnessTrainingLoadDatabase } from '@/lib/database/domains/fitnessTrainingLoad/types'
import {
  GalleryAlbumDatabase,
  GalleryAlbumSuggestionDatabase,
  GalleryDatabase,
  GalleryLookupCacheDatabase,
  GalleryMediaDatabase
} from '@/lib/database/domains/gallery/types'
import { ImportLockDatabase } from '@/lib/database/domains/importLock/types'
import { MediaEditDatabase } from '@/lib/database/domains/mediaEdit/types'
import { PdsDatabase } from '@/lib/database/domains/pds/types'
import { RateLimitDatabase } from '@/lib/database/domains/rateLimit/types'
import { RemoteSignatureSchemeDatabase } from '@/lib/database/domains/remoteSignatureScheme/types'
import { ServedDomainDatabase } from '@/lib/database/domains/servedDomain/types'
import { StravaArchiveImportDatabase } from '@/lib/database/domains/stravaArchiveImport/types'
import { WahooImportDatabase } from '@/lib/database/domains/wahooImport/types'
import {
  AccountDatabase,
  AccountNoteDatabase,
  ActorDatabase,
  ActorDomainBlockDatabase,
  AdminAccountDatabase,
  AdminDatabase,
  AnnouncementDatabase,
  BaseDatabase,
  BlockDatabase,
  BookmarkDatabase,
  CustomEmojiDatabase,
  DeadLetterJobDatabase,
  DirectConversationDatabase,
  EndorsementDatabase,
  FeaturedTagDatabase,
  FilterDatabase,
  FollowDatabase,
  FollowedTagDatabase,
  IdempotencyDatabase,
  InstanceActivityDatabase,
  InstanceRuleDatabase,
  LikeDatabase,
  LinkPreviewDatabase,
  ListDatabase,
  MarkerDatabase,
  MediaDatabase,
  ModerationDatabase,
  MuteDatabase,
  NotificationDatabase,
  OAuthDatabase,
  PushSubscriptionDatabase,
  QueueJobDatabase,
  RelayDatabase,
  ReportDatabase,
  ScheduledStatusDatabase,
  SearchDatabase,
  ServerFilterDatabase,
  ServerSettingDatabase,
  StatusDatabase,
  StatusDetectedLanguageDatabase,
  StatusMuteDatabase,
  StatusQuoteDatabase,
  StatusReactionDatabase,
  SuggestionDatabase,
  TimelineDatabase,
  TranslationCacheDatabase,
  TrendsDatabase
} from '@/lib/types/database/operations'

export type Database = AccountDatabase &
  AccountArchiveDatabase &
  AccountImportDatabase &
  AccountExportDatabase &
  AccountNoteDatabase &
  ActorDatabase &
  ActorDomainBlockDatabase &
  AdminDatabase &
  AnnouncementDatabase &
  InstanceActivityDatabase &
  InstanceRuleDatabase &
  FitnessBestEffortDatabase &
  FitnessTrainingLoadDatabase &
  FitnessFileDatabase &
  FitnessFileRouteDatabase &
  FitnessFileRouteDataDatabase &
  FitnessGearDatabase &
  FitnessPlannedRouteDatabase &
  FitnessRouteHeatmapDatabase &
  FitnessRouteHeatmapTileDatabase &
  FitnessSettingsDatabase &
  GalleryDatabase &
  GalleryAlbumDatabase &
  GalleryAlbumSuggestionDatabase &
  GalleryMediaDatabase &
  GalleryLookupCacheDatabase &
  ImportLockDatabase &
  BlueskyAccountDatabase &
  BlueskyDatabase &
  PdsDatabase &
  RateLimitDatabase &
  StravaArchiveImportDatabase &
  WahooImportDatabase &
  BulkImportDatabase &
  ActorMigrationDatabase &
  ActorHandleDatabase &
  BillingDatabase &
  ContentCheckDatabase &
  BlockDatabase &
  MuteDatabase &
  EndorsementDatabase &
  FeaturedTagDatabase &
  ListDatabase &
  FollowedTagDatabase &
  FilterDatabase &
  ServerFilterDatabase &
  ServerSettingDatabase &
  ServedDomainDatabase &
  BookmarkDatabase &
  CustomEmojiDatabase &
  DeadLetterJobDatabase &
  DeliveryInboxesDatabase &
  DirectConversationDatabase &
  FollowDatabase &
  LikeDatabase &
  LinkPreviewDatabase &
  MarkerDatabase &
  MediaDatabase &
  MediaEditDatabase &
  NotificationDatabase &
  OAuthDatabase &
  PushSubscriptionDatabase &
  QueueJobDatabase &
  RelayDatabase &
  RemoteSignatureSchemeDatabase &
  ReportDatabase &
  ModerationDatabase &
  AdminAccountDatabase &
  ScheduledStatusDatabase &
  SearchDatabase &
  StatusDatabase &
  StatusDetectedLanguageDatabase &
  StatusMuteDatabase &
  StatusQuoteDatabase &
  StatusReactionDatabase &
  SuggestionDatabase &
  TrendsDatabase &
  IdempotencyDatabase &
  TranslationCacheDatabase &
  TimelineDatabase &
  BaseDatabase
