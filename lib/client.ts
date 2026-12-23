// ============================================================================
// Activities.next API Client Facade
// Re-exports domain-specific client modules from ./client/*
// ============================================================================

// --- Accounts & Preferences ---
export * from './client/accountMigration'
export * from './client/accountPreferences'
export * from './client/accountArchives'
export * from './client/accountImports'
export * from './client/accounts'
export * from './client/accountSettings'
export * from './client/profile'
export * from './client/billing'
export * from './client/bootstrap'
export * from './client/bulkImports'

// --- Admin ---
export * from './client/adminAccounts'
export * from './client/adminDomains'
export * from './client/adminReports'
export * from './client/adminServerSettings'

// --- Announcements & Rules ---
export * from './client/announcements'
export * from './client/serverAnnouncements'
export * from './client/serverRules'

// --- Social & Statuses ---
export * from './client/bookmarkFolders'
export * from './client/conversations'
export * from './client/customEmojis'
export * from './client/directMessages'
export * from './client/filters'
export * from './client/gallery'
export * from './client/galleryAlbumSuggestions'
export * from './client/galleryAlbums'
export * from './client/galleryGear'
export * from './client/galleryMedia'
export * from './client/gallerySubjects'
export * from './client/lists'
export * from './client/media'
export * from './client/mediaEdit'
export * from './client/notifications'
export * from './client/notificationSettings'
export * from './client/passkeys'
export * from './client/people'
export * from './client/preview'
export * from './client/search'
export * from './client/session'
export * from './client/statuses'
export * from './client/tags'
export * from './client/timelines'
export * from './client/trends'

// --- Fitness & Strava ---
// Note: `./client/fitnessCalendar` and `./client/fitnessRoutes` validate API
// payloads with Zod and are imported directly by fitness pages so Zod stays
// out of the shared client barrel.
export * from './client/fitnessFiles'
export * from './client/fitnessGear'
export * from './client/fitnessGeneralSettings'
export * from './client/fitnessHeatmaps'
export * from './client/fitnessImports'
export * from './client/fitnessPlannedRoutes'
export * from './client/fitnessRecords'
export * from './client/fitnessThresholdHistory'
export * from './client/fitnessTraining'
export * from './client/strava'
export * from './client/wahoo'

// --- Offline & Sync ---
export * from './client/health'
export * from './client/offline'

// --- Telemetry ---
export * from './client/webVitals'

// --- HTTP & Base Utilities ---
export * from './client/http'
export { updateBlueskySharing } from '@/lib/client/blueskySharing'
export * from '@/lib/client/blueskyAccount'
export * from '@/lib/client/blueskyHosted'
