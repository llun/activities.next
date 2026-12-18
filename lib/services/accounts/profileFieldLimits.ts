// The same limits as Mastodon's `fields_attributes` (update_credentials). Kept
// free of imports so the settings form (a client component) can use them.
export const PROFILE_FIELD_LIMIT = 4
export const PROFILE_FIELD_NAME_MAX_LENGTH = 255
export const PROFILE_FIELD_VALUE_MAX_LENGTH = 2047
// update_credentials' display name and bio caps, which the v2 instance entity
// advertises as `configuration.accounts` (Mastodon 4.6).
export const DISPLAY_NAME_MAX_LENGTH = 255
export const NOTE_MAX_LENGTH = 500
