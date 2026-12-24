// GENERATED FILE — do not edit by hand.
// Regenerate with scripts/maintenance/generateDatabaseTypes.ts whenever a
// migration changes the schema (see docs/setup.md, "Regenerating the Kysely DB
// types"). The schema drift checks in PostgreSQL test shard 1 fail when this
// file drifts.
//
// The select side is what the database connection (lib/database/connection.ts)
// returns on BOTH backends after normalisation (lib/database/kysely/
// normalize.ts); the insert/update side is what both backends accept:
// - Timestamp: read as epoch milliseconds (branded as EpochMs), written as a
//   Date. Compare a timestamp column only through timestampValue() from
//   lib/database/kysely/dialect.ts: the brand stops bare numbers (PostgreSQL
//   rejects them), not read-back values, which must go through it too.
// - booleans, int8 and numeric read as boolean and number.
// - Json: read parsed, written as a JSON string.
// - Nullable<T> adds null; WithDefault<T> makes the column optional on insert
//   because both backends fill it in.
// - "Mismatch" marks a column whose type differs between
//   migrations/schema.sql and migrations/schema.sqlite.sql in a way that
//   changes what is read back; it is typed as either.
import type { ColumnType, InsertType, SelectType, UpdateType } from 'kysely'

// A plain number is not assignable to EpochMs, so comparing one fails to compile.
export type EpochMs = number & { readonly __brand: 'EpochMs' }
export type Timestamp = ColumnType<EpochMs, Date, Date>
export type Json = ColumnType<unknown, string, string>
export type Nullable<T> = ColumnType<
  SelectType<T> | null,
  InsertType<T> | null,
  UpdateType<T> | null
>
export type WithDefault<T> = ColumnType<
  SelectType<T>,
  InsertType<T> | undefined,
  UpdateType<T>
>

export interface AccountArchives {
  accountId: string
  bytes: Nullable<number>
  createdAt: WithDefault<Timestamp>
  error: Nullable<string>
  expiresAt: Nullable<Timestamp>
  heartbeatAt: WithDefault<Timestamp>
  id: string
  options: WithDefault<string>
  progress: Nullable<string>
  readyAt: Nullable<Timestamp>
  reapCount: WithDefault<number>
  status: WithDefault<string>
  storagePath: Nullable<string>
  storageToken: string
}

export interface AccountImportItems {
  actorId: string
  createdAt: WithDefault<Timestamp>
  data: Nullable<string>
  id: string
  importId: string
  kind: string
  position: number
  reason: Nullable<string>
  sourceId: string
  state: WithDefault<string>
  targetId: Nullable<string>
  updatedAt: WithDefault<Timestamp>
}

export interface AccountImports {
  accountId: string
  actorId: string
  archiveETag: Nullable<string>
  claimedUntil: Nullable<Timestamp>
  createdAt: WithDefault<Timestamp>
  cursor: Nullable<string>
  finishedAt: Nullable<Timestamp>
  id: string
  kind: Nullable<string>
  lastErrorCode: Nullable<string>
  options: WithDefault<string>
  phase: Nullable<string>
  progress: Nullable<string>
  runToken: Nullable<string>
  startedAt: Nullable<Timestamp>
  status: WithDefault<string>
  storageToken: string
  updatedAt: WithDefault<Timestamp>
  uploadedBytes: WithDefault<number>
}

export interface AccountNotes {
  actorHost: string
  actorId: string
  comment: WithDefault<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  targetActorHost: string
  targetActorId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface AccountProviders {
  accessToken: Nullable<string>
  accessTokenExpiresAt: Nullable<Timestamp>
  accountId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  idToken: Nullable<string>
  issuer: Nullable<string>
  password: Nullable<string>
  provider: Nullable<string>
  providerId: Nullable<string>
  refreshToken: Nullable<string>
  refreshTokenExpiresAt: Nullable<Timestamp>
  scope: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Accounts {
  approvedAt: Nullable<Timestamp>
  birthDate: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  defaultActorId: Nullable<string>
  disabledAt: Nullable<Timestamp>
  email: Nullable<string>
  emailChangeCode: Nullable<string>
  emailChangeCodeExpiresAt: Nullable<Timestamp>
  emailChangePending: Nullable<string>
  emailVerified: WithDefault<Nullable<boolean>>
  emailVerifiedAt: Nullable<Timestamp>
  iconUrl: Nullable<string>
  id: string
  image: Nullable<string>
  name: Nullable<string>
  passwordHash: Nullable<string>
  passwordResetCode: Nullable<string>
  passwordResetCodeExpiresAt: Nullable<Timestamp>
  role: Nullable<string>
  signUpDomain: Nullable<string>
  twoFactorEnabled: WithDefault<boolean>
  updatedAt: WithDefault<Nullable<Timestamp>>
  verificationCode: Nullable<string>
  verifiedAt: Nullable<Timestamp>
}

export interface ActorDomainBlocks {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  domain: string
  id: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface ActorHandles {
  actorId: string
  createdAt: WithDefault<Timestamp>
  domain: string
  id: string
  replacedAt: Nullable<Timestamp>
  username: string
}

export interface ActorMigrations {
  actorId: string
  createdAt: WithDefault<Timestamp>
  followersCount: WithDefault<number>
  id: string
  kind: string
  startedAt: Nullable<Timestamp>
  targetAcct: WithDefault<string>
  targetActorId: string
  updatedAt: WithDefault<Timestamp>
}

export interface Actors {
  accountId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  deletionScheduledAt: Nullable<Timestamp>
  deletionStatus: Nullable<string>
  domain: Nullable<string>
  id: Nullable<string>
  lastStatusAt: Nullable<Timestamp>
  name: Nullable<string>
  network: Nullable<string>
  privateKey: Nullable<string>
  publicId: Nullable<string>
  publicKey: Nullable<string>
  sensitizedAt: Nullable<Timestamp>
  settings: Nullable<Json>
  silencedAt: Nullable<Timestamp>
  summary: Nullable<string>
  suspendedAt: Nullable<Timestamp>
  type: WithDefault<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  username: Nullable<string>
}

export interface AnnouncementReactions {
  actorId: string
  announcementId: string
  createdAt: Timestamp
  name: string
}

export interface AnnouncementReads {
  actorId: string
  announcementId: string
  createdAt: Timestamp
}

export interface Announcements {
  allDay: WithDefault<boolean>
  createdAt: Timestamp
  domain: Nullable<string>
  endsAt: Nullable<Timestamp>
  id: string
  published: WithDefault<boolean>
  publishedAt: Nullable<Timestamp>
  startsAt: Nullable<Timestamp>
  text: string
  updatedAt: Timestamp
}

export interface Attachments {
  actorId: Nullable<string>
  blurhash: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  focusX: Nullable<number>
  focusY: Nullable<number>
  height: Nullable<number>
  id: string
  isRouteMap: WithDefault<boolean>
  mediaId: Nullable<number>
  mediaType: Nullable<string>
  name: Nullable<string>
  playbackType: Nullable<string>
  statusId: Nullable<string>
  thumbnailUrl: Nullable<string>
  type: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  url: Nullable<string>
  width: Nullable<number>
}

export interface BillingEvents {
  accountId: Nullable<string>
  createdAt: WithDefault<Timestamp>
  error: Nullable<string>
  eventId: string
  provider: string
  status: string
  type: string
  updatedAt: WithDefault<Timestamp>
}

export interface BillingSubscriptions {
  accountId: string
  billingInterval: Nullable<string>
  cancelAtPeriodEnd: WithDefault<boolean>
  createdAt: WithDefault<Timestamp>
  currentPeriodEnd: Nullable<Timestamp>
  eventAt: Nullable<Timestamp>
  extraStorage: WithDefault<number>
  lapseNotice: Nullable<string>
  lapsedAt: Nullable<Timestamp>
  nextExtraStorage: WithDefault<number>
  paidPeriods: WithDefault<number>
  plan: string
  provider: string
  providerCustomerId: Nullable<string>
  providerSubscriptionId: Nullable<string>
  status: string
  updatedAt: WithDefault<Timestamp>
}

export interface Blocks {
  actorHost: string
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  targetActorHost: string
  targetActorId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  uri: string
}

export interface BlueskyAccounts {
  actorId: string
  authType: string
  createdAt: WithDefault<Timestamp>
  crosspostByDefault: WithDefault<boolean>
  did: string
  domainHandle: WithDefault<boolean>
  handle: string
  homeOpenedAt: Nullable<Timestamp>
  instanceHandle: Nullable<string>
  lastSyncedAt: Nullable<Timestamp>
  notificationsSeenAt: Nullable<Timestamp>
  pdsUrl: string
  syncError: Nullable<string>
  updatedAt: WithDefault<Timestamp>
}

export interface BlueskyCrossposts {
  actorId: string
  attemptId: Nullable<string>
  cid: Nullable<string>
  createdAt: WithDefault<Timestamp>
  did: Nullable<string>
  error: Nullable<string>
  state: string
  statusId: string
  updatedAt: WithDefault<Timestamp>
  uri: Nullable<string>
}

export interface BlueskyFollows {
  actorId: string
  createdAt: WithDefault<Timestamp>
  targetActorId: string
  uri: string
}

export interface BlueskyInteractions {
  actorId: string
  createdAt: WithDefault<Timestamp>
  kind: string
  statusId: string
  uri: string
}

export interface BlueskyOauthStates {
  createdAt: WithDefault<Timestamp>
  expiresAt: Timestamp
  key: string
  state: string
}

export interface BlueskyPostEdits {
  actorId: string
  baseCid: string
  createdAt: WithDefault<Timestamp>
  did: string
  error: Nullable<string>
  newCid: Nullable<string>
  recordHash: Nullable<string>
  snapshot: Nullable<string>
  state: string
  statusId: string
  updatedAt: WithDefault<Timestamp>
  uri: string
}

export interface BlueskyProfileMerges {
  apActorId: string
  blueskyActorId: string
  createdAt: WithDefault<Timestamp>
  generation: string
}

export interface BlueskyRecordTombstones {
  createdAt: WithDefault<Timestamp>
  uri: string
}

export interface BlueskyRecords {
  cid: string
  createdAt: WithDefault<Timestamp>
  statusId: string
  uri: string
}

export interface BlueskyReplyWrites {
  actorId: string
  attemptId: Nullable<string>
  cid: Nullable<string>
  createdAt: WithDefault<Timestamp>
  did: string
  error: Nullable<string>
  parentStatusId: string
  record: string
  state: string
  statusId: string
  text: string
  updatedAt: WithDefault<Timestamp>
  uri: string
}

export interface BlueskySessions {
  canEditPosts: WithDefault<boolean>
  did: string
  session: string
  updatedAt: WithDefault<Timestamp>
}

export interface BookmarkFolders {
  actorId: string
  createdAt: WithDefault<Timestamp>
  id: string
  name: string
  updatedAt: WithDefault<Timestamp>
}

export interface Bookmarks {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  folderId: Nullable<string>
  id: WithDefault<number>
  sourceStatusId: Nullable<string>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface BulkImportRows {
  createdAt: WithDefault<Timestamp>
  data: string
  error: Nullable<string>
  id: string
  importId: string
  rowIndex: number
  state: WithDefault<string>
  updatedAt: WithDefault<Timestamp>
}

export interface BulkImports {
  actorId: string
  claimedUntil: Nullable<Timestamp>
  createdAt: WithDefault<Timestamp>
  finishedAt: Nullable<Timestamp>
  id: string
  importedItems: WithDefault<number>
  lastError: Nullable<string>
  listsPrepared: WithDefault<boolean>
  nextRowIndex: WithDefault<number>
  originalFilename: WithDefault<string>
  overwrite: WithDefault<boolean>
  overwriteDone: WithDefault<boolean>
  overwriteProgress: WithDefault<number>
  processedItems: WithDefault<number>
  runToken: Nullable<string>
  state: string
  totalItems: WithDefault<number>
  type: string
  updatedAt: WithDefault<Timestamp>
}

export interface Counters {
  bucketHour: Nullable<Timestamp>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  value: WithDefault<number>
}

export interface CustomEmojis {
  category: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  disabled: WithDefault<boolean>
  id: string
  shortcode: string
  staticUrl: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  url: string
  visibleInPicker: WithDefault<boolean>
}

export interface DeadLetterJobs {
  attempts: WithDefault<number>
  created_at: WithDefault<Nullable<Timestamp>>
  error_message: string
  error_stack: Nullable<string>
  id: string
  job_name: string
  payload: Json
  status: WithDefault<string>
  updated_at: WithDefault<Nullable<Timestamp>>
}

export interface DeletedAttachmentMedia {
  actorId: string
  attachmentId: string
  createdAt: WithDefault<Timestamp>
  mediaId: number
}

export interface DeliveryInboxFailures {
  createdAt: WithDefault<Timestamp>
  domain: string
  failureDays: WithDefault<number>
  firstFailureAt: Timestamp
  inbox: string
  lastError: Nullable<string>
  lastFailureAt: Timestamp
  lastFailureDay: Nullable<string>
  unavailableSince: Nullable<Timestamp>
  updatedAt: WithDefault<Timestamp>
}

export interface DirectConversationMemberships {
  actorId: string
  conversationId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  hiddenAt: Nullable<Timestamp>
  id: WithDefault<number>
  lastStatusCreatedAt: Timestamp
  lastStatusId: string
  readAt: Nullable<Timestamp>
  unread: WithDefault<boolean>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface DirectConversationParticipants {
  actorId: string
  conversationId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface DirectConversationStatuses {
  conversationId: string
  createdAt: Timestamp
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface DirectConversations {
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  rootStatusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface DomainFederationRules {
  createdAt: WithDefault<Nullable<Timestamp>>
  domain: string
  id: string
  obfuscate: WithDefault<boolean>
  privateComment: Nullable<string>
  publicComment: Nullable<string>
  rejectMedia: WithDefault<boolean>
  rejectReports: WithDefault<boolean>
  severity: Nullable<string>
  source: Nullable<string>
  type: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Domains {
  allowExistingUsers: WithDefault<boolean>
  allowedEmails: WithDefault<string>
  blueskyBareHandleActorId: Nullable<string>
  blueskyClientSignIn: Nullable<boolean>
  blueskyHostingAllowActors: Nullable<string>
  blueskyHostingAllowEmails: Nullable<string>
  blueskyHostingPolicy: Nullable<string>
  contactActorId: Nullable<string>
  contactEmail: Nullable<string>
  createdAt: WithDefault<Timestamp>
  description: Nullable<string>
  disabledFeatures: Nullable<string>
  domain: string
  emailFromAddress: Nullable<string>
  id: string
  lastCheckResult: Nullable<string>
  lastCheckStatus: Nullable<string>
  lastCheckedAt: Nullable<Timestamp>
  name: Nullable<string>
  privacyPolicy: Nullable<string>
  privacyPolicyUpdatedAt: Nullable<Timestamp>
  signupDailyLimit: Nullable<number>
  signupPlan: Nullable<string>
  signupsOpen: WithDefault<boolean>
  status: WithDefault<string>
  termsOfService: Nullable<string>
  termsOfServiceUpdatedAt: Nullable<Timestamp>
  updatedAt: WithDefault<Timestamp>
}

export interface Endorsements {
  actorHost: string
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: WithDefault<number>
  targetActorHost: string
  targetActorId: string
}

export interface FeaturedTags {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  name: string
  nameNormalized: string
}

export interface FederatedTimeline {
  createdAt: WithDefault<Nullable<Timestamp>>
  statusActorId: string
  statusId: string
}

export interface FilterKeywords {
  createdAt: WithDefault<Nullable<Timestamp>>
  filterId: string
  id: string
  keyword: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  wholeWord: WithDefault<boolean>
}

export interface FilterStatuses {
  createdAt: WithDefault<Nullable<Timestamp>>
  filterId: string
  id: string
  statusId: string
}

export interface Filters {
  actorId: string
  context: string
  createdAt: WithDefault<Nullable<Timestamp>>
  expiresAt: Nullable<number>
  filterAction: WithDefault<string>
  id: string
  title: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface FitnessBestEfforts {
  activityDate: Timestamp
  activityType: Nullable<string>
  actorId: string
  createdAt: WithDefault<Timestamp>
  fitnessFileId: string
  key: number
  kind: string
  statusId: string
  value: number
}

export interface FitnessFileLoads {
  activityDate: Timestamp
  activityType: Nullable<string>
  actorId: string
  createdAt: WithDefault<Timestamp>
  fitnessFileId: string
  heartRateHistogram: Nullable<string>
  heartRateSeconds: Nullable<number>
  normalizedPower: Nullable<number>
  powerSeconds: Nullable<number>
  statusId: string
}

export interface FitnessFileRouteData {
  actorId: string
  createdAt: WithDefault<Timestamp>
  fitnessFileId: string
  routeData: string
  sourceVersion: WithDefault<number>
  updatedAt: WithDefault<Timestamp>
}

export interface FitnessFileRoutes {
  actorId: string
  createdAt: Timestamp
  fitnessFileId: string
  maxLat: Nullable<number>
  maxLng: Nullable<number>
  minLat: Nullable<number>
  minLng: Nullable<number>
  pointCount: WithDefault<number>
  points: Nullable<string>
  sourceVersion: WithDefault<number>
  updatedAt: Timestamp
}

export interface FitnessFiles {
  activityStartTime: Nullable<Timestamp>
  activityType: Nullable<string>
  actorId: string
  avgHeartRate: Nullable<number>
  avgPower: Nullable<number>
  bytes: number
  createdAt: WithDefault<Nullable<Timestamp>>
  deletedAt: Nullable<Timestamp>
  description: Nullable<string>
  deviceGearId: Nullable<string>
  deviceManufacturer: Nullable<string>
  deviceName: Nullable<string>
  elevationGainMeters: Nullable<number>
  elevationSeries: Nullable<string>
  fileName: string
  fileType: string
  gearId: Nullable<string>
  hasMapData: WithDefault<Nullable<boolean>>
  id: string
  importBatchId: Nullable<string>
  importError: Nullable<string>
  importStatus: Nullable<string>
  isPrimary: WithDefault<boolean>
  mapError: Nullable<string>
  mapImageEmailPath: Nullable<string>
  mapImagePath: Nullable<string>
  maxHeartRate: Nullable<number>
  maxPower: Nullable<number>
  mimeType: string
  movingTimeSeconds: Nullable<number>
  path: string
  processingStatus: WithDefault<Nullable<string>>
  sourceUrl: Nullable<string>
  statusId: Nullable<string>
  totalDistanceMeters: Nullable<number>
  totalDurationSeconds: Nullable<number>
  totalWorkKj: Nullable<number>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface FitnessGearComponentPeriods {
  addedAt: Nullable<Timestamp>
  componentId: string
  createdAt: Timestamp
  id: string
  installSequence: number
  removedAt: Nullable<Timestamp>
  updatedAt: Timestamp
}

export interface FitnessGearComponents {
  brand: Nullable<string>
  componentType: string
  createdAt: Timestamp
  deletedAt: Nullable<Timestamp>
  gearId: string
  id: string
  lastAlertedDistanceMeters: Nullable<number>
  model: Nullable<string>
  productUrl: Nullable<string>
  serviceDistanceMeters: Nullable<number>
  updatedAt: Timestamp
}

export interface FitnessGears {
  actorId: string
  alertDistanceMeters: Nullable<number>
  bikeType: Nullable<string>
  brand: Nullable<string>
  createdAt: Timestamp
  defaultSports: Nullable<string>
  deletedAt: Nullable<Timestamp>
  deviceKey: Nullable<string>
  id: string
  kind: string
  lastAlertedDistanceMeters: Nullable<number>
  model: Nullable<string>
  name: string
  notes: Nullable<string>
  productUrl: Nullable<string>
  retiredAt: Nullable<Timestamp>
  updatedAt: Timestamp
  weightKilograms: Nullable<number>
}

export interface FitnessImportLocks {
  createdAt: WithDefault<Nullable<Timestamp>>
  expiresAt: number
  lockKey: string
  token: string
}

export interface FitnessPlannedRoutes {
  actorId: string
  createdAt: WithDefault<Timestamp>
  description: Nullable<string>
  distanceMeters: number
  elevationGainMeters: Nullable<number>
  elevationLossMeters: Nullable<number>
  id: string
  name: string
  previewPolyline: string
  route: string
  shareToken: Nullable<string>
  sport: string
  updatedAt: WithDefault<Timestamp>
}

export interface FitnessRouteHeatmapPyramids {
  activityCount: WithDefault<number>
  actorId: string
  claimSeq: WithDefault<number>
  completedAt: Nullable<Timestamp>
  createdAt: Timestamp
  cursorCreatedAt: Nullable<Timestamp>
  cursorId: Nullable<string>
  error: Nullable<string>
  id: string
  lastOpenedAt: Nullable<Timestamp>
  pointCount: WithDefault<number>
  scannedCount: WithDefault<number>
  status: WithDefault<string>
  tileCount: WithDefault<number>
  totalCount: WithDefault<number>
  updatedAt: Timestamp
  variantKey: WithDefault<string>
  version: WithDefault<number>
}

export interface FitnessRouteHeatmapRegionNames {
  actorId: string
  createdAt: Timestamp
  name: string
  region: string
  updatedAt: Timestamp
}

export interface FitnessRouteHeatmapTiles {
  actorId: string
  createdAt: Timestamp
  pointCount: WithDefault<number>
  pyramidId: string
  segments: Nullable<string>
  tileKey: string
  updatedAt: Timestamp
  version: WithDefault<number>
  x: number
  y: number
  z: number
}

export interface FitnessRouteHeatmaps {
  activityCount: WithDefault<number>
  activityType: Nullable<string>
  activityTypeKey: WithDefault<string>
  actorId: string
  bounds: Nullable<string>
  createdAt: Timestamp
  cursorOffset: WithDefault<number>
  deletedAt: Nullable<Timestamp>
  error: Nullable<string>
  id: string
  isPartial: WithDefault<boolean>
  periodEnd: Nullable<Timestamp>
  periodKey: string
  periodStart: Nullable<Timestamp>
  periodType: string
  pointCount: WithDefault<number>
  region: WithDefault<string>
  segments: Nullable<string>
  shareToken: Nullable<string>
  status: WithDefault<string>
  totalCount: WithDefault<number>
  updatedAt: Timestamp
}

export interface FitnessSettings {
  accessToken: Nullable<string>
  actorId: string
  captionAverages: WithDefault<boolean>
  clientId: Nullable<string>
  clientSecret: Nullable<string>
  connectionError: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  credentialVersion: WithDefault<number>
  defaultVisibility: Nullable<string>
  deletedAt: Nullable<Timestamp>
  functionalThresholdPower: Nullable<number>
  generateRouteDescription: WithDefault<boolean>
  grantedScopes: Nullable<string>
  id: string
  lastImportAt: Nullable<Timestamp>
  lastWebhookAt: Nullable<Timestamp>
  maxHeartRate: Nullable<number>
  oauthState: Nullable<string>
  oauthStateExpiry: Nullable<Timestamp>
  privacyHideRadiusMeters: Nullable<number>
  privacyHomeLatitude: Nullable<number>
  privacyHomeLongitude: Nullable<number>
  privacyLocations: WithDefault<Json>
  providerEnvironment: Nullable<string>
  providerUserId: Nullable<string>
  refreshToken: Nullable<string>
  restingHeartRate: Nullable<number>
  serviceType: string
  tokenExpiresAt: Nullable<Timestamp>
  updatedAt: WithDefault<Nullable<Timestamp>>
  wahooWebhookToken: Nullable<string>
  wahooWebhookTokenHash: Nullable<string>
  webhookToken: Nullable<string>
}

export interface FitnessThresholdHistory {
  actorId: string
  createdAt: WithDefault<Timestamp>
  effectiveFrom: Timestamp
  functionalThresholdPower: Nullable<number>
  id: string
  maxHeartRate: Nullable<number>
  restingHeartRate: Nullable<number>
  source: Nullable<string>
  updatedAt: WithDefault<Timestamp>
}

export interface FollowedTags {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  name: string
  nameNormalized: string
}

export interface Follows {
  actorHost: Nullable<string>
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  inbox: Nullable<string>
  languages: Nullable<string>
  notify: WithDefault<boolean>
  reblogs: WithDefault<boolean>
  sharedInbox: Nullable<string>
  status: Nullable<string>
  targetActorHost: Nullable<string>
  targetActorId: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface GalleryAlbumItems {
  actorId: string
  albumId: string
  createdAt: Timestamp
  mediaId: number
}

export interface GalleryAlbums {
  actorId: string
  coverMediaId: Nullable<number>
  createdAt: Timestamp
  description: Nullable<string>
  id: string
  sortOrder: WithDefault<string>
  title: string
  updatedAt: Timestamp
  visibility: WithDefault<string>
}

export interface GalleryGears {
  actorId: string
  brand: Nullable<string>
  clockOffsetSeconds: Nullable<number>
  createdAt: Timestamp
  deletedAt: Nullable<Timestamp>
  deviceKey: Nullable<string>
  id: string
  kind: string
  model: Nullable<string>
  name: string
  productUrl: Nullable<string>
  retiredAt: Nullable<Timestamp>
  updatedAt: Timestamp
}

export interface GalleryLookupCache {
  expiresAt: Timestamp
  fetchedAt: Timestamp
  key: string
  kind: string
  outcome: string
  value: Nullable<string>
}

export interface GallerySettings {
  actorId: string
  allowEmptyDescription: WithDefault<boolean>
  autoDescribe: WithDefault<boolean>
  createdAt: Timestamp
  defaultPlacePrecision: WithDefault<string>
  galleryDefault: WithDefault<string>
  hiddenLocations: WithDefault<string>
  hideThreatenedPlaces: WithDefault<boolean>
  lifeListPublic: WithDefault<boolean>
  mapPublic: WithDefault<boolean>
  photoEnhance: WithDefault<boolean>
  showGear: WithDefault<boolean>
  subjectConfidenceThreshold: WithDefault<number>
  subjectHashtags: WithDefault<boolean>
  subjectSuggestionMode: WithDefault<string>
  updatedAt: Timestamp
}

export interface HeldPosts {
  actorId: string
  appealText: Nullable<string>
  appealedAt: Nullable<Timestamp>
  createdAt: WithDefault<Timestamp>
  decidedAt: Nullable<Timestamp>
  decidedByActorId: Nullable<string>
  id: string
  idempotencyKey: Nullable<string>
  params: string
  reasons: string
  state: string
  statusId: Nullable<string>
  updatedAt: WithDefault<Timestamp>
}

export interface IdempotencyKeys {
  actorId: string
  contentHash: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  key: string
  state: WithDefault<string>
  stateChangedAt: Nullable<Timestamp>
  statusId: string
}

export interface InstanceRules {
  createdAt: Timestamp
  domain: Nullable<string>
  hint: WithDefault<string>
  id: string
  position: WithDefault<number>
  text: string
  updatedAt: Timestamp
}

export interface Jwks {
  alg: Nullable<string>
  createdAt: WithDefault<Timestamp>
  crv: Nullable<string>
  expiresAt: Nullable<Timestamp>
  id: string
  privateKey: string
  publicKey: string
}

export interface Likes {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface LinkPreviews {
  authorName: Nullable<string>
  authorUrl: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  description: Nullable<string>
  error: Nullable<string>
  fediverseCreator: Nullable<string>
  fetchStatus: WithDefault<string>
  imageHeight: Nullable<number>
  imageUrl: Nullable<string>
  imageWidth: Nullable<number>
  publishedAt: Nullable<Timestamp>
  siteName: Nullable<string>
  title: Nullable<string>
  type: WithDefault<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  url: string
  urlHash: string
}

export interface ListAccounts {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  listId: string
  targetActorId: string
}

export interface Lists {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  exclusive: WithDefault<boolean>
  id: string
  repliesPolicy: WithDefault<string>
  title: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Markers {
  actorId: string
  id: string
  lastReadId: string
  timeline: string
  updatedAt: WithDefault<Timestamp>
  version: WithDefault<number>
}

export interface MediaChecks {
  createdAt: WithDefault<Timestamp>
  mediaId: Nullable<number>
  path: string
  reasons: string
  verdict: string
}

export interface MediaEditFiles {
  actorId: string
  bytes: number
  createdAt: WithDefault<Timestamp>
  id: string
  mediaId: number
  metaData: string
  mimeType: string
  path: string
  slot: string
}

export interface Medias {
  accountId: Nullable<string>
  actorId: Nullable<string>
  blurhash: Nullable<string>
  cameraGearId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  description: Nullable<string>
  editRecipe: Nullable<string>
  editSaveId: Nullable<string>
  editVersion: WithDefault<number>
  editedAt: Nullable<Timestamp>
  exposure: Nullable<string>
  focusX: Nullable<number>
  focusY: Nullable<number>
  galleryAddedAt: Nullable<Timestamp>
  id: WithDefault<number>
  inGallery: WithDefault<boolean>
  lensGearId: Nullable<string>
  original: Nullable<string>
  originalBytes: Nullable<number>
  originalFileName: Nullable<string>
  originalMetaData: Nullable<Json>
  originalMimeType: Nullable<string>
  placeCountryCode: Nullable<string>
  placeLatitude: Nullable<number>
  placeLongitude: Nullable<number>
  placeLookupAt: Nullable<Timestamp>
  placeLookupStatus: Nullable<string>
  placeName: Nullable<string>
  placeNameSource: Nullable<string>
  placePrecision: Nullable<string>
  sortAt: Nullable<Timestamp>
  subjectCategory: Nullable<string>
  subjectIucnCategory: Nullable<string>
  subjectLookupAt: Nullable<Timestamp>
  subjectLookupStatus: Nullable<string>
  subjectName: Nullable<string>
  subjectScientificName: Nullable<string>
  subjectSuggestions: Nullable<string>
  subjectTaxonKey: Nullable<string>
  subjectTaxonPath: Nullable<string>
  subjectTaxonRank: Nullable<string>
  takenAt: Nullable<Timestamp>
  thumbnail: Nullable<string>
  thumbnailBytes: Nullable<number>
  thumbnailMetaData: Nullable<Json>
  thumbnailMimeType: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface ModerationActions {
  action: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  moderatorAccountId: string
  moderatorActorId: Nullable<string>
  reportId: Nullable<string>
  targetActorId: string
  text: WithDefault<string>
}

export interface Mutes {
  actorHost: string
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  endsAt: Nullable<number>
  id: string
  notifications: WithDefault<boolean>
  targetActorHost: string
  targetActorId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Notifications {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  filtered: WithDefault<boolean>
  followId: Nullable<string>
  groupKey: Nullable<string>
  id: string
  isRead: WithDefault<Nullable<boolean>>
  reactionName: Nullable<string>
  readAt: Nullable<Timestamp>
  sourceActorId: string
  statusId: Nullable<string>
  type: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface OauthAccessToken {
  authorizationCodeId: Nullable<string>
  clientId: string
  confirmation: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  expiresAt: Timestamp
  id: string
  referenceId: Nullable<string>
  refreshId: Nullable<string>
  requestedUserInfoClaims: Nullable<string>
  resources: Nullable<string>
  revoked: Nullable<Timestamp>
  scopes: string
  sessionId: Nullable<string>
  token: string
  userId: Nullable<string>
}

export interface OauthClient {
  applicationType: Nullable<string>
  backchannelLogoutSessionRequired: Nullable<boolean>
  backchannelLogoutUri: Nullable<string>
  clientCredentialsScopes: Nullable<string>
  clientDiscoveryId: Nullable<string>
  clientId: string
  clientSecret: Nullable<string>
  contacts: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  disabled: WithDefault<Nullable<boolean>>
  dpopBoundAccessTokens: WithDefault<Nullable<boolean>>
  enableEndSession: Nullable<boolean>
  grantTypes: Nullable<string>
  icon: Nullable<string>
  id: string
  jwks: Nullable<string>
  jwksUri: Nullable<string>
  metadata: Nullable<string>
  name: Nullable<string>
  policy: Nullable<string>
  postLogoutRedirectUris: Nullable<string>
  public: Nullable<boolean>
  redirectUris: string
  referenceId: Nullable<string>
  requirePKCE: Nullable<boolean>
  responseTypes: Nullable<string>
  scopes: Nullable<string>
  skipConsent: Nullable<boolean>
  softwareId: Nullable<string>
  softwareStatement: Nullable<string>
  softwareVersion: Nullable<string>
  subjectType: Nullable<string>
  tokenEndpointAuthMethod: Nullable<string>
  tos: Nullable<string>
  type: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  uri: Nullable<string>
  userId: Nullable<string>
}

export interface OauthClientAssertion {
  expiresAt: Timestamp
  id: string
}

export interface OauthClientResource {
  clientId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  metadata: Nullable<string>
  resourceId: string
}

export interface OauthConsent {
  clientId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  referenceId: Nullable<string>
  requestedUserInfoClaims: Nullable<string>
  resources: Nullable<string>
  scopes: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  userId: Nullable<string>
}

export interface OauthRefreshToken {
  authTime: Nullable<Timestamp>
  authorizationCodeId: Nullable<string>
  clientId: string
  confirmation: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  expiresAt: Timestamp
  id: string
  referenceId: Nullable<string>
  requestedUserInfoClaims: Nullable<string>
  resources: Nullable<string>
  revoked: Nullable<Timestamp>
  rotatedAt: Nullable<Timestamp>
  rotationReplayExpiresAt: Nullable<Timestamp>
  rotationReplayResponse: Nullable<string>
  scopes: string
  sessionId: Nullable<string>
  token: string
  userId: string
}

export interface OauthResource {
  accessTokenTtl: Nullable<number>
  allowedScopes: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  customClaims: Nullable<string>
  disabled: Nullable<boolean>
  dpopBoundAccessTokensRequired: Nullable<boolean>
  id: string
  identifier: string
  metadata: Nullable<string>
  name: string
  policyVersion: Nullable<number>
  refreshTokenTtl: Nullable<number>
  signingAlgorithm: Nullable<string>
  signingKeyId: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Passkey {
  aaguid: Nullable<string>
  backedUp: WithDefault<boolean>
  counter: WithDefault<number>
  createdAt: WithDefault<Timestamp>
  credentialID: string
  deviceType: string
  id: string
  name: Nullable<string>
  publicKey: string
  rpID: Nullable<string>
  transports: Nullable<string>
  userId: string
}

export interface PdsAppPasswords {
  createdAt: WithDefault<Timestamp>
  did: string
  id: string
  lastUsedAt: Nullable<Timestamp>
  name: string
  passwordHash: string
  prefix: string
  privileged: WithDefault<boolean>
}

export interface PdsBacklinks {
  collection: string
  did: string
  linkTo: string
  path: string
  rkey: string
}

export interface PdsBlobs {
  cid: string
  createdAt: WithDefault<Timestamp>
  did: string
  mimeType: string
  size: number
  storageKey: string
}

export interface PdsBlocks {
  bytes: Buffer
  cid: string
  createdAt: WithDefault<Timestamp>
  did: string
  repoRev: string
}

export interface PdsEvents {
  createdAt: WithDefault<Timestamp>
  did: string
  payload: Buffer
  seq: WithDefault<number>
  type: string
}

export interface PdsOauthAuthorizedClients {
  clientId: string
  createdAt: WithDefault<Timestamp>
  did: string
  scope: string
  updatedAt: WithDefault<Timestamp>
}

export interface PdsOauthRequests {
  clientAuth: Json
  clientId: string
  codeExpiresAt: Nullable<Timestamp>
  codeHash: Nullable<string>
  createdAt: WithDefault<Timestamp>
  did: Nullable<string>
  domain: string
  dpopJkt: string
  expiresAt: Timestamp
  id: string
  parameters: Json
}

export interface PdsOauthSessions {
  clientAuth: Json
  clientId: string
  createdAt: WithDefault<Timestamp>
  did: string
  domain: string
  dpopJkt: string
  expiresAt: Timestamp
  id: string
  lastUsedAt: Nullable<Timestamp>
  refreshExpiresAt: Timestamp
  refreshTokenHash: string
  scope: string
  updatedAt: WithDefault<Timestamp>
}

export interface PdsPendingAccounts {
  actorId: string
  createdAt: WithDefault<Timestamp>
  did: string
  domain: string
  handle: string
  plcOperation: string
  signingKey: string
}

export interface PdsPreferences {
  did: string
  preferences: string
  updatedAt: WithDefault<Timestamp>
}

export interface PdsRecordBlobs {
  blobCid: string
  did: string
  recordUri: string
}

export interface PdsRecords {
  cid: string
  collection: string
  did: string
  indexedAt: WithDefault<Timestamp>
  repoRev: string
  rkey: string
}

export interface PdsRepos {
  actorId: string
  createdAt: WithDefault<Timestamp>
  did: string
  domain: string
  handle: Nullable<string>
  kemKey: Nullable<string>
  kemKeyDid: Nullable<string>
  kemPublishedAt: Nullable<Timestamp>
  plcOperation: Nullable<string>
  recoveryKeyDid: Nullable<string>
  rev: Nullable<string>
  rootCid: Nullable<string>
  signingKey: string
  signingKeyDid: string
  status: WithDefault<string>
  updatedAt: WithDefault<Timestamp>
}

export interface PdsSessionRefreshTokens {
  createdAt: WithDefault<Timestamp>
  graceExpiresAt: Timestamp
  jti: string
  nextJti: string
  sessionId: string
}

export interface PdsSessions {
  appPasswordId: string
  createdAt: WithDefault<Timestamp>
  currentRefreshJti: string
  did: string
  expiresAt: Timestamp
  id: string
  previousRefreshGraceExpiresAt: Nullable<Timestamp>
  previousRefreshJti: Nullable<string>
  refreshedAt: Nullable<Timestamp>
}

export interface PdsSpaceMembers {
  canRead: boolean
  canWrite: boolean
  createdAt: WithDefault<Timestamp>
  memberDid: string
  spaceId: number
}

export interface PdsSpaceNotifyRegistrations {
  endpoint: string
  expiresAt: Timestamp
  expiryNotified: WithDefault<boolean>
  id: WithDefault<number>
  noticeAttempts: WithDefault<number>
  noticeUntil: Nullable<Timestamp>
  pendingNotice: Nullable<string>
  registrationKey: string
  spaceId: number
  token: string
}

export interface PdsSpaceRecordBlobs {
  blobCid: string
  did: string
  path: string
  spaceId: number
}

export interface PdsSpaceRecordOplog {
  cid: Nullable<string>
  collection: string
  createdAt: WithDefault<Timestamp>
  idx: number
  prev: Nullable<string>
  rev: string
  rkey: string
  spaceId: number
}

export interface PdsSpaceRecords {
  cid: string
  collection: string
  did: string
  indexedAt: WithDefault<Timestamp>
  path: string
  repoRev: string
  rkey: string
  spaceId: number
  value: Buffer
}

export interface PdsSpaceRevokedCredentials {
  credentialKey: string
  expiresAt: Timestamp
}

export interface PdsSpaceWriters {
  data: Buffer
  removedAt: Nullable<Timestamp>
  repoRev: string
  spaceId: number
  spaceRev: string
  writerDid: string
}

export interface PdsSpaces {
  authorityDid: string
  createdAt: WithDefault<Timestamp>
  deletedAt: Nullable<Timestamp>
  did: string
  id: WithDefault<number>
  policy: Nullable<string>
  rev: Nullable<string>
  setHash: Nullable<Buffer>
  skey: string
  spaceType: string
  uri: string
}

export interface PollAnswers {
  actorId: string
  answerId: WithDefault<number>
  choice: number
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface PollChoices {
  choiceId: WithDefault<number>
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: Nullable<string>
  title: Nullable<string>
  totalVotes: WithDefault<number>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface PollVoters {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  id: WithDefault<number>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface PushSubscriptions {
  accessToken: Nullable<string>
  actorId: string
  alerts: Nullable<string>
  auth: string
  createdAt: WithDefault<Nullable<Timestamp>>
  endpoint: string
  id: string
  p256dh: string
  policy: WithDefault<string>
  standard: WithDefault<boolean>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface QueueJobs {
  attempts: WithDefault<number>
  claim_token: WithDefault<Nullable<string>>
  created_at: WithDefault<Nullable<Timestamp>>
  id: string
  last_error_message: Nullable<string>
  last_error_stack: Nullable<string>
  max_retries: WithDefault<number>
  name: string
  next_run_at: WithDefault<Timestamp>
  payload: Json
  status: WithDefault<string>
  updated_at: WithDefault<Nullable<Timestamp>>
}

export interface RateLimit {
  count: number
  id: string
  key: string
  lastRequest: number
}

export interface Recipients {
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  statusId: Nullable<string>
  type: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface Relays {
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  followActivityId: Nullable<string>
  id: string
  inboxUrl: string
  lastError: Nullable<string>
  state: WithDefault<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface RemoteSignatureSchemes {
  createdAt: WithDefault<Timestamp>
  domain: string
  expiresAt: Timestamp
  scheme: string
  updatedAt: WithDefault<Timestamp>
}

export interface Reports {
  actionTaken: WithDefault<boolean>
  actionTakenAt: Nullable<Timestamp>
  actionTakenByActorId: Nullable<string>
  actorId: string
  assignedActorId: Nullable<string>
  category: WithDefault<string>
  comment: WithDefault<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  domain: Nullable<string>
  forward: WithDefault<boolean>
  id: string
  ruleIds: WithDefault<string>
  statusIds: WithDefault<string>
  targetActorId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface ScheduledStatuses {
  actorId: string
  createdAt: Timestamp
  id: string
  params: string
  scheduledAt: Timestamp
  updatedAt: Timestamp
}

export interface SearchDocuments {
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  discoverable: Nullable<boolean>
  documentText: string
  entityCreatedAt: Nullable<Timestamp>
  entityId: string
  entityType: string
  id: string
  lastPostAt: Nullable<Timestamp>
  postCount: Nullable<number>
  updatedAt: WithDefault<Nullable<Timestamp>>
  visibility: Nullable<string>
}

/** Exists only on SQLite; guard every query on it with a SQLite check. */
export interface SearchDocumentsFts {
  documentText: Nullable<string>
  id: Nullable<string>
}

export interface ServerFilterKeywords {
  createdAt: WithDefault<Nullable<Timestamp>>
  filterId: string
  id: string
  keyword: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  wholeWord: WithDefault<boolean>
}

export interface ServerFilters {
  context: string
  createdAt: WithDefault<Nullable<Timestamp>>
  expiresAt: Nullable<number>
  filterAction: WithDefault<string>
  id: string
  title: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface ServerSettings {
  createdAt: Timestamp
  key: string
  updatedAt: Timestamp
  value: string
}

export interface Sessions {
  accountId: Nullable<string>
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  expireAt: Nullable<Timestamp>
  id: string
  ipAddress: Nullable<string>
  token: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  userAgent: Nullable<string>
}

export interface StatusDetectedLanguages {
  confidence: Nullable<number>
  createdAt: WithDefault<Nullable<Timestamp>>
  language: string
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface StatusHistory {
  createdAt: WithDefault<Nullable<Timestamp>>
  data: Nullable<Json>
  id: WithDefault<number>
  statusId: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface StatusLinkPreviews {
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  urlHash: string
}

export interface StatusMutes {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface StatusPins {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface StatusQuotes {
  authorizationUri: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  quoteRequestId: Nullable<string>
  quotedStatusId: string
  state: WithDefault<string>
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface StatusReactions {
  actorId: string
  createdAt: WithDefault<Nullable<Timestamp>>
  name: string
  statusId: string
  updatedAt: WithDefault<Nullable<Timestamp>>
  url: Nullable<string>
}

export interface Statuses {
  actorId: Nullable<string>
  applicationName: Nullable<string>
  applicationWebsite: Nullable<string>
  blueskyLabels: Nullable<string>
  content: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  network: Nullable<string>
  originalStatusId: Nullable<string>
  publicId: Nullable<string>
  reply: Nullable<string>
  replyHash: Nullable<string>
  type: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  url: Nullable<string>
  urlHash: Nullable<string>
}

export interface StravaArchiveImports {
  actorId: string
  archiveFitnessFileId: string
  archiveId: string
  batchId: string
  completedActivitiesCount: WithDefault<number>
  createdAt: WithDefault<Timestamp>
  failedActivitiesCount: WithDefault<number>
  firstFailureMessage: Nullable<string>
  id: string
  lastError: Nullable<string>
  mediaAttachmentRetry: WithDefault<number>
  nextActivityIndex: WithDefault<number>
  pendingMediaActivities: Nullable<string>
  resolvedAt: Nullable<Timestamp>
  status: string
  totalActivitiesCount: Nullable<number>
  updatedAt: WithDefault<Timestamp>
  visibility: string
}

export interface SuggestionDismissals {
  actorId: string
  createdAt: Timestamp
  targetActorId: string
}

export interface Tags {
  createdAt: WithDefault<Nullable<Timestamp>>
  id: string
  name: Nullable<string>
  nameNormalized: Nullable<string>
  statusId: Nullable<string>
  type: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
  value: Nullable<string>
}

export interface Timelines {
  actorId: Nullable<string>
  createdAt: WithDefault<Nullable<Timestamp>>
  id: WithDefault<number>
  statusActorId: Nullable<string>
  statusId: Nullable<string>
  timeline: Nullable<string>
  updatedAt: WithDefault<Nullable<Timestamp>>
}

export interface TranslationCache {
  content: string
  createdAt: WithDefault<Nullable<Timestamp>>
  detectedSourceLanguage: Nullable<string>
  provider: string
  sourceHash: string
  sourceLanguage: string
  targetLanguage: string
}

export interface TwoFactor {
  backupCodes: string
  failedVerificationCount: WithDefault<number>
  id: string
  lockedUntil: Nullable<Timestamp>
  secret: string
  userId: string
  verified: WithDefault<boolean>
}

export interface Verification {
  createdAt: WithDefault<Timestamp>
  expiresAt: Timestamp
  id: string
  identifier: string
  updatedAt: WithDefault<Timestamp>
  value: string
}

export interface WahooHistoryImports {
  actorId: string
  completed: WithDefault<number>
  createdAt: WithDefault<Timestamp>
  failed: WithDefault<number>
  fromDate: string
  id: string
  lastError: Nullable<string>
  nextPage: WithDefault<number>
  providerUserId: string
  scanComplete: WithDefault<boolean>
  status: WithDefault<string>
  toDate: string
  total: WithDefault<number>
  updatedAt: WithDefault<Timestamp>
}

export interface WahooImports {
  actorId: string
  attempts: WithDefault<number>
  createdAt: WithDefault<Timestamp>
  fitnessFileId: Nullable<string>
  hadStatus: WithDefault<boolean>
  historyImportId: Nullable<string>
  id: string
  lastError: Nullable<string>
  providerUserId: string
  status: WithDefault<string>
  statusId: Nullable<string>
  summaryId: Nullable<string>
  summaryUpdatedAt: Nullable<Timestamp>
  updatedAt: WithDefault<Timestamp>
  workoutId: string
}

export interface DB {
  account_archives: AccountArchives
  account_import_items: AccountImportItems
  account_imports: AccountImports
  account_notes: AccountNotes
  account_providers: AccountProviders
  accounts: Accounts
  actor_domain_blocks: ActorDomainBlocks
  actor_handles: ActorHandles
  actor_migrations: ActorMigrations
  actors: Actors
  announcement_reactions: AnnouncementReactions
  announcement_reads: AnnouncementReads
  announcements: Announcements
  attachments: Attachments
  billing_events: BillingEvents
  billing_subscriptions: BillingSubscriptions
  blocks: Blocks
  bluesky_accounts: BlueskyAccounts
  bluesky_crossposts: BlueskyCrossposts
  bluesky_follows: BlueskyFollows
  bluesky_interactions: BlueskyInteractions
  bluesky_oauth_states: BlueskyOauthStates
  bluesky_post_edits: BlueskyPostEdits
  bluesky_profile_merges: BlueskyProfileMerges
  bluesky_record_tombstones: BlueskyRecordTombstones
  bluesky_records: BlueskyRecords
  bluesky_reply_writes: BlueskyReplyWrites
  bluesky_sessions: BlueskySessions
  bookmark_folders: BookmarkFolders
  bookmarks: Bookmarks
  bulk_import_rows: BulkImportRows
  bulk_imports: BulkImports
  counters: Counters
  customEmojis: CustomEmojis
  dead_letter_jobs: DeadLetterJobs
  deleted_attachment_media: DeletedAttachmentMedia
  delivery_inbox_failures: DeliveryInboxFailures
  direct_conversation_memberships: DirectConversationMemberships
  direct_conversation_participants: DirectConversationParticipants
  direct_conversation_statuses: DirectConversationStatuses
  direct_conversations: DirectConversations
  domain_federation_rules: DomainFederationRules
  domains: Domains
  endorsements: Endorsements
  featured_tags: FeaturedTags
  federated_timeline: FederatedTimeline
  filter_keywords: FilterKeywords
  filter_statuses: FilterStatuses
  filters: Filters
  fitness_best_efforts: FitnessBestEfforts
  fitness_file_loads: FitnessFileLoads
  fitness_file_route_data: FitnessFileRouteData
  fitness_file_routes: FitnessFileRoutes
  fitness_files: FitnessFiles
  fitness_gear_component_periods: FitnessGearComponentPeriods
  fitness_gear_components: FitnessGearComponents
  fitness_gears: FitnessGears
  fitness_import_locks: FitnessImportLocks
  fitness_planned_routes: FitnessPlannedRoutes
  fitness_route_heatmap_pyramids: FitnessRouteHeatmapPyramids
  fitness_route_heatmap_region_names: FitnessRouteHeatmapRegionNames
  fitness_route_heatmap_tiles: FitnessRouteHeatmapTiles
  fitness_route_heatmaps: FitnessRouteHeatmaps
  fitness_settings: FitnessSettings
  fitness_threshold_history: FitnessThresholdHistory
  followed_tags: FollowedTags
  follows: Follows
  gallery_album_items: GalleryAlbumItems
  gallery_albums: GalleryAlbums
  gallery_gears: GalleryGears
  gallery_lookup_cache: GalleryLookupCache
  gallery_settings: GallerySettings
  held_posts: HeldPosts
  idempotency_keys: IdempotencyKeys
  instance_rules: InstanceRules
  jwks: Jwks
  likes: Likes
  link_previews: LinkPreviews
  list_accounts: ListAccounts
  lists: Lists
  markers: Markers
  media_checks: MediaChecks
  media_edit_files: MediaEditFiles
  medias: Medias
  moderation_actions: ModerationActions
  mutes: Mutes
  notifications: Notifications
  oauthAccessToken: OauthAccessToken
  oauthClient: OauthClient
  oauthClientAssertion: OauthClientAssertion
  oauthClientResource: OauthClientResource
  oauthConsent: OauthConsent
  oauthRefreshToken: OauthRefreshToken
  oauthResource: OauthResource
  passkey: Passkey
  pds_app_passwords: PdsAppPasswords
  pds_backlinks: PdsBacklinks
  pds_blobs: PdsBlobs
  pds_blocks: PdsBlocks
  pds_events: PdsEvents
  pds_oauth_authorized_clients: PdsOauthAuthorizedClients
  pds_oauth_requests: PdsOauthRequests
  pds_oauth_sessions: PdsOauthSessions
  pds_pending_accounts: PdsPendingAccounts
  pds_preferences: PdsPreferences
  pds_record_blobs: PdsRecordBlobs
  pds_records: PdsRecords
  pds_repos: PdsRepos
  pds_session_refresh_tokens: PdsSessionRefreshTokens
  pds_sessions: PdsSessions
  pds_space_members: PdsSpaceMembers
  pds_space_notify_registrations: PdsSpaceNotifyRegistrations
  pds_space_record_blobs: PdsSpaceRecordBlobs
  pds_space_record_oplog: PdsSpaceRecordOplog
  pds_space_records: PdsSpaceRecords
  pds_space_revoked_credentials: PdsSpaceRevokedCredentials
  pds_space_writers: PdsSpaceWriters
  pds_spaces: PdsSpaces
  poll_answers: PollAnswers
  poll_choices: PollChoices
  poll_voters: PollVoters
  push_subscriptions: PushSubscriptions
  queue_jobs: QueueJobs
  rateLimit: RateLimit
  recipients: Recipients
  relays: Relays
  remote_signature_schemes: RemoteSignatureSchemes
  reports: Reports
  scheduled_statuses: ScheduledStatuses
  search_documents: SearchDocuments
  search_documents_fts: SearchDocumentsFts
  server_filter_keywords: ServerFilterKeywords
  server_filters: ServerFilters
  server_settings: ServerSettings
  sessions: Sessions
  status_detected_languages: StatusDetectedLanguages
  status_history: StatusHistory
  status_link_previews: StatusLinkPreviews
  status_mutes: StatusMutes
  status_pins: StatusPins
  status_quotes: StatusQuotes
  status_reactions: StatusReactions
  statuses: Statuses
  strava_archive_imports: StravaArchiveImports
  suggestion_dismissals: SuggestionDismissals
  tags: Tags
  timelines: Timelines
  translation_cache: TranslationCache
  twoFactor: TwoFactor
  verification: Verification
  wahoo_history_imports: WahooHistoryImports
  wahoo_imports: WahooImports
}
