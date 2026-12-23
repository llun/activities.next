/** Object-store prefix for raw PDS blobs. Never served by the public media route. */
export const PDS_BLOB_STORAGE_PREFIX = 'pds-blobs'

/**
 * Whether a storage-root-relative file path (a directory listing or an S3 key)
 * is a raw PDS blob. Separators are normalised and the prefix compared without
 * case, as a case-insensitive filesystem would.
 *
 * These bytes are referenced by `pds_blobs.storageKey`, not by any `medias`
 * row, so a tool that decides what is orphaned from the media tables alone
 * would report every one of them as unreferenced.
 */
export const isPdsBlobStoragePath = (file: string) => {
  const normalized = file.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
  return (
    normalized === PDS_BLOB_STORAGE_PREFIX ||
    normalized.startsWith(`${PDS_BLOB_STORAGE_PREFIX}/`)
  )
}

/** Maximum length of a DID stored in PDS tables. */
export const MAX_PDS_DID_LENGTH = 255

/**
 * Maximum length of an outside DID Spaces deal with: a space's authority, or a
 * service that calls about one. Longer ones are refused before any lookup.
 */
export const MAX_PDS_SPACE_DID_LENGTH = 512

/** Maximum length of a collection NSID a write may name. */
export const MAX_PDS_NSID_LENGTH = 255

/** Maximum CBOR-encoded size of a single ATProto record (1 MiB). */
export const MAX_PDS_RECORD_SIZE_BYTES = 1024 * 1024

/** Maximum framed CAR byte length of the `blocks` field in a `#commit` event (2,000,000 bytes). */
export const MAX_PDS_COMMIT_BYTES = 2_000_000

/** Maximum number of write operations allowed in one applyPdsWrites call. */
export const MAX_PDS_WRITES_PER_COMMIT = 200

/** Maximum size of a single PDS blob upload (50 MiB). */
export const MAX_PDS_BLOB_SIZE_BYTES = 50 * 1024 * 1024

/** Per-DID cap on the declared bytes of uploads running at once (200 MiB). */
export const MAX_PDS_UPLOAD_BYTES_IN_FLIGHT = 200 * 1024 * 1024

/** Per-DID cap on all stored blob bytes (10 GiB). */
export const MAX_PDS_BLOB_TOTAL_BYTES = 10 * 1024 * 1024 * 1024

/** Per-DID cap on uploaded blobs no record references yet (1 GiB). */
export const MAX_PDS_STAGED_BLOB_BYTES = 1024 * 1024 * 1024

/** Age after which a blob no record references is deleted (24 hours). */
export const PDS_STAGED_BLOB_TTL_MS = 24 * 60 * 60 * 1000

/** Retention window for sequenced PDS events in `pds_events` (7 days). */
export const PDS_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/**
 * How long a sync service that registered for a space's updates is still owed
 * its last notice (the space was deleted, or the registration lapsed), and how
 * long a lapsed registration is kept (72 hours).
 */
export const PDS_SPACE_NOTICE_WINDOW_MS = 72 * 60 * 60 * 1000

/** Per-space cap on registrations for its updates that have not lapsed. */
export const MAX_PDS_SPACE_REGISTRATIONS = 200

/** How many of those are kept for the space's authority. */
export const PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY = 20

/** How many of those one address may have, once others than the authority ask. */
export const MAX_PDS_SPACE_REGISTRATIONS_PER_HOST = 50

/** Per-space cap on its member list, which one commit may publish whole. */
export const MAX_PDS_SPACE_MEMBERS = 1_000

/**
 * How many writers a space that lets anyone write takes: past it, only its
 * authority and members become new ones.
 */
export const MAX_PDS_SPACE_WRITERS = 2_000

/** Per-DID cap on the spaces of other authorities the account has records in. */
export const MAX_PDS_FOREIGN_SPACES = 1_000

/**
 * How many of those may be one authority's, so an app allowed to write to the
 * spaces of one cannot take every place by making keys up.
 */
export const MAX_PDS_FOREIGN_SPACES_PER_AUTHORITY = 200

/** PostgreSQL LISTEN/NOTIFY channel signalled when a `pds_events` row is inserted. */
export const PDS_EVENTS_NOTIFY_CHANNEL = 'pds_events'

/**
 * PostgreSQL transaction-scoped advisory lock key acquired before inserting
 * into `pds_events` so concurrent transactions commit in strict `seq` order
 * (ASCII `'pdsevent'` as a positive 64-bit signed integer).
 */
export const PDS_EVENTS_APPEND_LOCK_KEY = 0x7064736576656e74n
