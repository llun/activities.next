SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE TABLE public.account_archives (
    id character varying(255) NOT NULL,
    "accountId" character varying(255) NOT NULL,
    status character varying(32) DEFAULT 'queued'::character varying NOT NULL,
    options text DEFAULT '{}'::text NOT NULL,
    "storageToken" character varying(64) NOT NULL,
    progress text,
    "storagePath" character varying(512),
    bytes bigint,
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "heartbeatAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "reapCount" integer DEFAULT 0 NOT NULL,
    "readyAt" timestamp with time zone,
    "expiresAt" timestamp with time zone
);

CREATE TABLE public.account_import_items (
    id character varying(255) NOT NULL,
    "importId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    kind character varying(64) NOT NULL,
    "sourceId" character varying(512) NOT NULL,
    "position" integer NOT NULL,
    data text,
    state character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    reason text,
    "targetId" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.account_imports (
    id character varying(255) NOT NULL,
    "accountId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    status character varying(32) DEFAULT 'queued'::character varying NOT NULL,
    kind character varying(32),
    options text DEFAULT '{}'::text NOT NULL,
    "storageToken" character varying(64) NOT NULL,
    "uploadedBytes" bigint DEFAULT 0 NOT NULL,
    "archiveETag" text,
    progress text,
    phase character varying(64),
    cursor text,
    "runToken" character varying(255),
    "claimedUntil" timestamp with time zone,
    "lastErrorCode" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "startedAt" timestamp with time zone,
    "finishedAt" timestamp with time zone,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.account_notes (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "actorHost" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "targetActorHost" character varying(255) NOT NULL,
    comment text DEFAULT ''::text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.account_providers (
    id character varying(255) NOT NULL,
    "accountId" character varying(255),
    provider character varying(255),
    "providerId" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    password text,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp with time zone,
    "refreshTokenExpiresAt" timestamp with time zone,
    scope text,
    issuer character varying(255)
);

CREATE TABLE public.accounts (
    id character varying(255) NOT NULL,
    email character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "passwordHash" character varying(255),
    "verificationCode" character varying(255),
    "verifiedAt" timestamp with time zone,
    "defaultActorId" character varying(255),
    "emailChangePending" character varying(255),
    "emailChangeCode" character varying(255),
    "emailChangeCodeExpiresAt" timestamp with time zone,
    "emailVerifiedAt" timestamp with time zone,
    "passwordResetCode" character varying(255),
    "passwordResetCodeExpiresAt" timestamp with time zone,
    name character varying(255),
    image text,
    "emailVerified" boolean DEFAULT false,
    "iconUrl" character varying(255),
    role text,
    "twoFactorEnabled" boolean DEFAULT false NOT NULL,
    "disabledAt" timestamp with time zone,
    "approvedAt" timestamp with time zone,
    "signUpDomain" character varying(255),
    "birthDate" text
);

CREATE TABLE public.actor_domain_blocks (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.actor_handles (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    username character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "replacedAt" timestamp with time zone
);

CREATE TABLE public.actor_migrations (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "targetAcct" character varying(255) DEFAULT ''::character varying NOT NULL,
    kind character varying(255) NOT NULL,
    "followersCount" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "startedAt" timestamp with time zone
);

CREATE TABLE public.actors (
    id character varying(255),
    username character varying(255),
    "accountId" character varying(255),
    name character varying(255),
    summary text,
    "publicKey" text,
    "privateKey" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    settings jsonb,
    domain character varying(255),
    "deletionStatus" character varying(255),
    "deletionScheduledAt" timestamp with time zone,
    type character varying(255) DEFAULT 'Person'::character varying NOT NULL,
    "lastStatusAt" timestamp with time zone,
    "suspendedAt" timestamp with time zone,
    "silencedAt" timestamp with time zone,
    "sensitizedAt" timestamp with time zone,
    "publicId" character varying(36),
    network character varying(16)
);

CREATE TABLE public.announcement_reactions (
    "announcementId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.announcement_reads (
    "announcementId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.announcements (
    id character varying(255) NOT NULL,
    text text NOT NULL,
    published boolean DEFAULT false NOT NULL,
    "allDay" boolean DEFAULT false NOT NULL,
    "startsAt" timestamp with time zone,
    "endsAt" timestamp with time zone,
    "publishedAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    domain character varying(255)
);

CREATE TABLE public.attachments (
    id character varying(255) NOT NULL,
    "statusId" character varying(255),
    url character varying(255),
    "mediaType" character varying(255),
    type character varying(255),
    width integer,
    height integer,
    name text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "actorId" character varying(255),
    "mediaId" integer,
    blurhash character varying(255),
    "focusX" double precision,
    "focusY" double precision,
    "thumbnailUrl" character varying(255),
    "playbackType" character varying(32),
    "isRouteMap" boolean DEFAULT false NOT NULL
);

CREATE TABLE public.billing_events (
    provider character varying(32) NOT NULL,
    "eventId" character varying(255) NOT NULL,
    type character varying(128) NOT NULL,
    status character varying(16) NOT NULL,
    "accountId" character varying(255),
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.billing_subscriptions (
    "accountId" character varying(255) NOT NULL,
    plan character varying(32) NOT NULL,
    "billingInterval" character varying(16),
    status character varying(32) NOT NULL,
    provider character varying(32) NOT NULL,
    "providerCustomerId" character varying(255),
    "providerSubscriptionId" character varying(255),
    "currentPeriodEnd" timestamp with time zone,
    "cancelAtPeriodEnd" boolean DEFAULT false NOT NULL,
    "paidPeriods" integer DEFAULT 0 NOT NULL,
    "lapsedAt" timestamp with time zone,
    "lapseNotice" character varying(32),
    "eventAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "extraStorage" integer DEFAULT 0 NOT NULL,
    "nextExtraStorage" integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.blocks (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "actorHost" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "targetActorHost" character varying(255) NOT NULL,
    uri character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.bluesky_accounts (
    "actorId" character varying(255) NOT NULL,
    did character varying(255) NOT NULL,
    handle character varying(255) NOT NULL,
    "pdsUrl" character varying(2048) NOT NULL,
    "authType" character varying(16) NOT NULL,
    "domainHandle" boolean DEFAULT false NOT NULL,
    "instanceHandle" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastSyncedAt" timestamp with time zone,
    "syncError" text,
    "notificationsSeenAt" timestamp with time zone,
    "crosspostByDefault" boolean DEFAULT true NOT NULL,
    "homeOpenedAt" timestamp with time zone
);

CREATE TABLE public.bluesky_crossposts (
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    uri character varying(512),
    cid character varying(255),
    state character varying(16) NOT NULL,
    "attemptId" character varying(64),
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    did character varying(255)
);

CREATE TABLE public.bluesky_follows (
    "actorId" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    uri character varying(512) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_interactions (
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    kind character varying(16) NOT NULL,
    uri character varying(512) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_oauth_states (
    key character varying(255) NOT NULL,
    state text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_post_edits (
    uri character varying(512) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    did character varying(255) NOT NULL,
    "baseCid" character varying(255) NOT NULL,
    "newCid" character varying(255),
    "recordHash" character varying(64),
    snapshot text,
    state character varying(16) NOT NULL,
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_profile_merges (
    "apActorId" character varying(255) NOT NULL,
    "blueskyActorId" character varying(255) NOT NULL,
    generation character varying(36) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_record_tombstones (
    uri character varying(512) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_records (
    "statusId" character varying(255) NOT NULL,
    uri character varying(512) NOT NULL,
    cid character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_reply_writes (
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    did character varying(255) NOT NULL,
    uri character varying(512) NOT NULL,
    "parentStatusId" character varying(255) NOT NULL,
    record text NOT NULL,
    text text NOT NULL,
    state character varying(16) NOT NULL,
    "attemptId" character varying(64),
    cid character varying(255),
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bluesky_sessions (
    did character varying(255) NOT NULL,
    session text NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "canEditPosts" boolean DEFAULT false NOT NULL
);

CREATE TABLE public.bookmark_folders (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(120) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bookmarks (
    id bigint NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "sourceStatusId" character varying(255),
    "folderId" character varying(255)
);

CREATE SEQUENCE public.bookmarks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.bookmarks_id_seq OWNED BY public.bookmarks.id;

CREATE TABLE public.bulk_import_rows (
    id character varying(255) NOT NULL,
    "importId" character varying(255) NOT NULL,
    "rowIndex" integer NOT NULL,
    data text NOT NULL,
    state character varying(255) DEFAULT 'pending'::character varying NOT NULL,
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.bulk_imports (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    type character varying(255) NOT NULL,
    overwrite boolean DEFAULT false NOT NULL,
    state character varying(255) NOT NULL,
    "originalFilename" character varying(255) DEFAULT ''::character varying NOT NULL,
    "totalItems" integer DEFAULT 0 NOT NULL,
    "processedItems" integer DEFAULT 0 NOT NULL,
    "importedItems" integer DEFAULT 0 NOT NULL,
    "overwriteDone" boolean DEFAULT false NOT NULL,
    "nextRowIndex" integer DEFAULT 0 NOT NULL,
    "overwriteProgress" integer DEFAULT 0 NOT NULL,
    "listsPrepared" boolean DEFAULT false NOT NULL,
    "runToken" character varying(255),
    "claimedUntil" timestamp with time zone,
    "lastError" text,
    "finishedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.counters (
    id text NOT NULL,
    value bigint DEFAULT '0'::bigint NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "bucketHour" timestamp with time zone
);

CREATE TABLE public."customEmojis" (
    id character varying(255) NOT NULL,
    shortcode character varying(255) NOT NULL,
    url text NOT NULL,
    "staticUrl" text NOT NULL,
    category character varying(255),
    "visibleInPicker" boolean DEFAULT true NOT NULL,
    disabled boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.dead_letter_jobs (
    id character varying(255) NOT NULL,
    job_name character varying(255) NOT NULL,
    payload jsonb NOT NULL,
    error_message text NOT NULL,
    error_stack text,
    attempts integer DEFAULT 1 NOT NULL,
    status character varying(32) DEFAULT 'failed'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.deleted_attachment_media (
    "attachmentId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "mediaId" integer NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.delivery_inbox_failures (
    inbox text NOT NULL,
    domain text NOT NULL,
    "failureDays" integer DEFAULT 0 NOT NULL,
    "lastFailureDay" text,
    "firstFailureAt" timestamp with time zone NOT NULL,
    "lastFailureAt" timestamp with time zone NOT NULL,
    "unavailableSince" timestamp with time zone,
    "lastError" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.direct_conversation_memberships (
    id bigint NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "conversationId" character varying(255) NOT NULL,
    "lastStatusId" character varying(255) NOT NULL,
    "lastStatusCreatedAt" timestamp with time zone NOT NULL,
    unread boolean DEFAULT false NOT NULL,
    "readAt" timestamp with time zone,
    "hiddenAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.direct_conversation_memberships_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.direct_conversation_memberships_id_seq OWNED BY public.direct_conversation_memberships.id;

CREATE TABLE public.direct_conversation_participants (
    id character varying(255) NOT NULL,
    "conversationId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.direct_conversation_statuses (
    "conversationId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.direct_conversations (
    id character varying(255) NOT NULL,
    "rootStatusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.domain_federation_rules (
    id character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    type character varying(255) NOT NULL,
    severity character varying(255),
    "rejectMedia" boolean DEFAULT false NOT NULL,
    "rejectReports" boolean DEFAULT false NOT NULL,
    "privateComment" text,
    "publicComment" text,
    obfuscate boolean DEFAULT false NOT NULL,
    source character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.domains (
    id character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    status character varying(16) DEFAULT 'off'::character varying NOT NULL,
    name character varying(255),
    "signupsOpen" boolean DEFAULT false NOT NULL,
    "allowedEmails" text DEFAULT '[]'::text NOT NULL,
    "allowExistingUsers" boolean DEFAULT false NOT NULL,
    "lastCheckedAt" timestamp with time zone,
    "lastCheckStatus" character varying(16),
    "lastCheckResult" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    description text,
    "contactEmail" character varying(255),
    "termsOfService" text,
    "termsOfServiceUpdatedAt" timestamp with time zone,
    "privacyPolicy" text,
    "privacyPolicyUpdatedAt" timestamp with time zone,
    "disabledFeatures" text,
    "blueskyHostingPolicy" character varying(16),
    "blueskyHostingAllowEmails" text,
    "blueskyHostingAllowActors" text,
    "blueskyBareHandleActorId" character varying(255),
    "blueskyClientSignIn" boolean,
    "signupPlan" character varying(32),
    "contactActorId" character varying(255),
    "emailFromAddress" character varying(255),
    "signupDailyLimit" integer
);

CREATE TABLE public.endorsements (
    id integer NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "actorHost" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "targetActorHost" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.endorsements_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.endorsements_id_seq OWNED BY public.endorsements.id;

CREATE TABLE public.featured_tags (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "nameNormalized" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.federated_timeline (
    "statusId" character varying(255) NOT NULL,
    "statusActorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.filter_keywords (
    id character varying(255) NOT NULL,
    "filterId" character varying(255) NOT NULL,
    keyword text NOT NULL,
    "wholeWord" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.filter_statuses (
    id character varying(255) NOT NULL,
    "filterId" character varying(255) NOT NULL,
    "statusId" text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.filters (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    title character varying(255) NOT NULL,
    context text NOT NULL,
    "filterAction" character varying(255) DEFAULT 'warn'::character varying NOT NULL,
    "expiresAt" bigint,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.fitness_best_efforts (
    "fitnessFileId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "activityType" character varying(255),
    kind character varying(16) NOT NULL,
    key double precision NOT NULL,
    value double precision NOT NULL,
    "activityDate" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.fitness_file_loads (
    "fitnessFileId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "activityType" character varying(255),
    "activityDate" timestamp with time zone NOT NULL,
    "powerSeconds" double precision,
    "normalizedPower" double precision,
    "heartRateSeconds" double precision,
    "heartRateHistogram" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.fitness_file_route_data (
    "fitnessFileId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "routeData" text NOT NULL,
    "sourceVersion" integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.fitness_file_routes (
    "fitnessFileId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    points text,
    "pointCount" integer DEFAULT 0 NOT NULL,
    "minLat" double precision,
    "maxLat" double precision,
    "minLng" double precision,
    "maxLng" double precision,
    "sourceVersion" integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.fitness_files (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255),
    path character varying(255) NOT NULL,
    "fileName" character varying(255) NOT NULL,
    "fileType" character varying(255) NOT NULL,
    "mimeType" character varying(255) NOT NULL,
    bytes bigint NOT NULL,
    description text,
    "hasMapData" boolean DEFAULT false,
    "mapImagePath" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" timestamp with time zone,
    "processingStatus" character varying(255) DEFAULT 'pending'::character varying,
    "totalDistanceMeters" real,
    "totalDurationSeconds" real,
    "elevationGainMeters" real,
    "activityType" character varying(255),
    "activityStartTime" timestamp with time zone,
    "isPrimary" boolean DEFAULT true NOT NULL,
    "importBatchId" character varying(255),
    "importStatus" character varying(255),
    "importError" text,
    "deviceManufacturer" character varying(255),
    "deviceName" character varying(255),
    "sourceUrl" text,
    "movingTimeSeconds" real,
    "mapImageEmailPath" character varying(255),
    "mapError" text,
    "gearId" character varying(255),
    "deviceGearId" character varying(255),
    "avgPower" integer,
    "maxPower" integer,
    "avgHeartRate" integer,
    "maxHeartRate" integer,
    "totalWorkKj" integer,
    "elevationSeries" text
);

CREATE TABLE public.fitness_gear_component_periods (
    id character varying(255) NOT NULL,
    "componentId" character varying(255) NOT NULL,
    "installSequence" integer NOT NULL,
    "addedAt" timestamp with time zone,
    "removedAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.fitness_gear_components (
    id character varying(255) NOT NULL,
    "gearId" character varying(255) NOT NULL,
    "componentType" character varying(255) NOT NULL,
    brand character varying(255),
    model character varying(255),
    "serviceDistanceMeters" real,
    "lastAlertedDistanceMeters" real,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "deletedAt" timestamp with time zone,
    "productUrl" character varying(255)
);

CREATE TABLE public.fitness_gears (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    kind character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    brand character varying(255),
    model character varying(255),
    "bikeType" character varying(255),
    "weightKilograms" real,
    "defaultSports" text,
    "alertDistanceMeters" real,
    "lastAlertedDistanceMeters" real,
    notes text,
    "retiredAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "deletedAt" timestamp with time zone,
    "deviceKey" character varying(255),
    "productUrl" character varying(255)
);

CREATE TABLE public.fitness_import_locks (
    "lockKey" character varying(255) NOT NULL,
    token character varying(255) NOT NULL,
    "expiresAt" bigint NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.fitness_planned_routes (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    sport character varying(64) NOT NULL,
    "distanceMeters" double precision NOT NULL,
    "elevationGainMeters" double precision,
    "elevationLossMeters" double precision,
    "previewPolyline" text NOT NULL,
    route text NOT NULL,
    "shareToken" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.fitness_route_heatmap_pyramids (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    status character varying(255) DEFAULT 'idle'::character varying NOT NULL,
    error text,
    version integer DEFAULT 0 NOT NULL,
    "claimSeq" integer DEFAULT 0 NOT NULL,
    "totalCount" integer DEFAULT 0 NOT NULL,
    "scannedCount" integer DEFAULT 0 NOT NULL,
    "activityCount" integer DEFAULT 0 NOT NULL,
    "tileCount" integer DEFAULT 0 NOT NULL,
    "pointCount" integer DEFAULT 0 NOT NULL,
    "cursorCreatedAt" timestamp with time zone,
    "cursorId" character varying(255),
    "completedAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "variantKey" character varying(255) DEFAULT ''::character varying NOT NULL,
    "lastOpenedAt" timestamp with time zone
);

CREATE TABLE public.fitness_route_heatmap_region_names (
    "actorId" character varying(255) NOT NULL,
    region character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.fitness_route_heatmap_tiles (
    "actorId" character varying(255) NOT NULL,
    "tileKey" character varying(255) NOT NULL,
    z integer NOT NULL,
    x integer NOT NULL,
    y integer NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    segments text,
    "pointCount" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "pyramidId" character varying(255) NOT NULL
);

CREATE TABLE public.fitness_route_heatmaps (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "activityType" character varying(255),
    "activityTypeKey" character varying(255) DEFAULT ''::character varying NOT NULL,
    "periodType" character varying(255) NOT NULL,
    "periodKey" character varying(255) NOT NULL,
    region character varying(255) DEFAULT ''::character varying NOT NULL,
    "periodStart" timestamp with time zone,
    "periodEnd" timestamp with time zone,
    bounds text,
    segments text,
    status character varying(255) DEFAULT 'pending'::character varying NOT NULL,
    error text,
    "activityCount" integer DEFAULT 0 NOT NULL,
    "pointCount" integer DEFAULT 0 NOT NULL,
    "cursorOffset" integer DEFAULT 0 NOT NULL,
    "isPartial" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "deletedAt" timestamp with time zone,
    "totalCount" integer DEFAULT 0 NOT NULL,
    "shareToken" character varying(255)
);

CREATE TABLE public.fitness_settings (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "serviceType" character varying(255) NOT NULL,
    "clientId" character varying(255),
    "clientSecret" text,
    "webhookToken" character varying(255),
    "accessToken" text,
    "refreshToken" text,
    "tokenExpiresAt" timestamp with time zone,
    "oauthState" character varying(255),
    "oauthStateExpiry" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" timestamp with time zone,
    "privacyHomeLatitude" double precision,
    "privacyHomeLongitude" double precision,
    "privacyHideRadiusMeters" integer,
    "privacyLocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "defaultVisibility" character varying(255),
    "providerUserId" character varying(255),
    "providerEnvironment" character varying(255),
    "grantedScopes" character varying(255),
    "wahooWebhookToken" text,
    "wahooWebhookTokenHash" character varying(255),
    "lastWebhookAt" timestamp with time zone,
    "lastImportAt" timestamp with time zone,
    "connectionError" text,
    "credentialVersion" integer DEFAULT 0 NOT NULL,
    "generateRouteDescription" boolean DEFAULT false NOT NULL,
    "maxHeartRate" integer,
    "restingHeartRate" integer,
    "functionalThresholdPower" integer,
    "captionAverages" boolean DEFAULT false NOT NULL
);

CREATE TABLE public.fitness_threshold_history (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "effectiveFrom" timestamp with time zone NOT NULL,
    "functionalThresholdPower" integer,
    "maxHeartRate" integer,
    "restingHeartRate" integer,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    source character varying(16)
);

CREATE TABLE public.followed_tags (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "nameNormalized" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.follows (
    id character varying(255) NOT NULL,
    "actorId" character varying(255),
    "actorHost" character varying(255),
    "targetActorId" character varying(255),
    "targetActorHost" character varying(255),
    status character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    inbox character varying(255),
    "sharedInbox" character varying(255),
    reblogs boolean DEFAULT true NOT NULL,
    notify boolean DEFAULT false NOT NULL,
    languages text
);

CREATE TABLE public.gallery_album_items (
    "albumId" character varying(255) NOT NULL,
    "mediaId" integer NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.gallery_albums (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    title character varying(120) NOT NULL,
    description text,
    "coverMediaId" integer,
    visibility character varying(16) DEFAULT 'public'::character varying NOT NULL,
    "sortOrder" character varying(16) DEFAULT 'taken_desc'::character varying NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.gallery_gears (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    kind character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    brand character varying(255),
    model character varying(255),
    "productUrl" character varying(255),
    "deviceKey" character varying(255),
    "retiredAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "deletedAt" timestamp with time zone,
    "clockOffsetSeconds" integer
);

CREATE TABLE public.gallery_lookup_cache (
    kind character varying(32) NOT NULL,
    key character varying(255) NOT NULL,
    outcome character varying(8) NOT NULL,
    value text,
    "fetchedAt" timestamp with time zone NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.gallery_settings (
    "actorId" character varying(255) NOT NULL,
    "autoDescribe" boolean DEFAULT true NOT NULL,
    "allowEmptyDescription" boolean DEFAULT true NOT NULL,
    "subjectHashtags" boolean DEFAULT true NOT NULL,
    "galleryDefault" character varying(255) DEFAULT 'subject'::character varying NOT NULL,
    "defaultPlacePrecision" character varying(255) DEFAULT 'hidden'::character varying NOT NULL,
    "showGear" boolean DEFAULT true NOT NULL,
    "mapPublic" boolean DEFAULT true NOT NULL,
    "lifeListPublic" boolean DEFAULT false NOT NULL,
    "hiddenLocations" text DEFAULT '[]'::text NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "hideThreatenedPlaces" boolean DEFAULT true NOT NULL,
    "subjectSuggestionMode" character varying(16) DEFAULT 'model'::character varying NOT NULL,
    "subjectConfidenceThreshold" integer DEFAULT 70 NOT NULL,
    "photoEnhance" boolean DEFAULT true NOT NULL
);

CREATE TABLE public.held_posts (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    params text NOT NULL,
    state character varying(16) NOT NULL,
    reasons text NOT NULL,
    "idempotencyKey" character varying(255),
    "statusId" character varying(255),
    "appealText" text,
    "appealedAt" timestamp with time zone,
    "decidedAt" timestamp with time zone,
    "decidedByActorId" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.idempotency_keys (
    "actorId" character varying(255) NOT NULL,
    key character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "contentHash" character varying(64),
    state character varying(16) DEFAULT 'complete'::character varying NOT NULL,
    "stateChangedAt" timestamp with time zone
);

CREATE TABLE public.instance_rules (
    id character varying(255) NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    text text NOT NULL,
    hint text DEFAULT ''::text NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    domain character varying(255)
);

CREATE TABLE public.jwks (
    id character varying(255) NOT NULL,
    "publicKey" text NOT NULL,
    "privateKey" text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp with time zone,
    alg character varying(255),
    crv character varying(255)
);

CREATE TABLE public.kysely_migration (
    name character varying(255) NOT NULL,
    "timestamp" character varying(255) NOT NULL
);

CREATE TABLE public.kysely_migration_lock (
    id character varying(255) NOT NULL,
    is_locked integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.likes (
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.link_previews (
    "urlHash" character varying(64) NOT NULL,
    url text NOT NULL,
    type character varying(32) DEFAULT 'link'::character varying NOT NULL,
    title text,
    description text,
    "siteName" character varying(255),
    "authorName" character varying(255),
    "authorUrl" text,
    "imageUrl" text,
    "imageWidth" integer,
    "imageHeight" integer,
    "publishedAt" timestamp with time zone,
    "fetchStatus" character varying(32) DEFAULT 'pending'::character varying NOT NULL,
    error text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "fediverseCreator" character varying(255)
);

CREATE TABLE public.list_accounts (
    id character varying(255) NOT NULL,
    "listId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.lists (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    title character varying(255) NOT NULL,
    "repliesPolicy" character varying(255) DEFAULT 'list'::character varying NOT NULL,
    exclusive boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.markers (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    timeline character varying(255) NOT NULL,
    "lastReadId" text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.media_checks (
    path character varying(255) NOT NULL,
    "mediaId" integer,
    verdict character varying(16) NOT NULL,
    reasons text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.media_edit_files (
    id character varying(36) NOT NULL,
    "mediaId" integer NOT NULL,
    "actorId" character varying(255) NOT NULL,
    slot character varying(64) NOT NULL,
    path character varying(255) NOT NULL,
    bytes bigint NOT NULL,
    "mimeType" character varying(64) NOT NULL,
    "metaData" text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.medias (
    id integer NOT NULL,
    "actorId" character varying(255),
    original character varying(255),
    thumbnail character varying(255),
    description text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "accountId" character varying(255),
    "originalMimeType" character varying(255),
    "originalBytes" bigint,
    "thumbnailBytes" bigint,
    "thumbnailMimeType" character varying(255),
    "originalMetaData" jsonb,
    "thumbnailMetaData" jsonb,
    "originalFileName" character varying(255),
    "focusX" double precision,
    "focusY" double precision,
    blurhash character varying(255),
    "subjectName" character varying(255),
    "subjectScientificName" character varying(255),
    "subjectCategory" character varying(32),
    "takenAt" timestamp with time zone,
    "cameraGearId" character varying(255),
    "lensGearId" character varying(255),
    exposure text,
    "placeName" character varying(255),
    "placeLatitude" double precision,
    "placeLongitude" double precision,
    "placePrecision" character varying(16),
    "inGallery" boolean DEFAULT false NOT NULL,
    "subjectTaxonKey" character varying(32),
    "subjectTaxonPath" text,
    "subjectIucnCategory" character varying(2),
    "subjectLookupStatus" character varying(16),
    "subjectLookupAt" timestamp with time zone,
    "subjectSuggestions" text,
    "placeCountryCode" character varying(2),
    "placeNameSource" character varying(16),
    "placeLookupStatus" character varying(16),
    "placeLookupAt" timestamp with time zone,
    "editRecipe" text,
    "editVersion" integer DEFAULT 0 NOT NULL,
    "editedAt" timestamp with time zone,
    "editSaveId" character varying(36),
    "galleryAddedAt" timestamp with time zone,
    "sortAt" timestamp with time zone,
    "subjectTaxonRank" text
);

CREATE SEQUENCE public.medias_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.medias_id_seq OWNED BY public.medias.id;

CREATE TABLE public.moderation_actions (
    id character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "moderatorAccountId" character varying(255) NOT NULL,
    "moderatorActorId" character varying(255),
    action character varying(32) NOT NULL,
    "reportId" character varying(255),
    text text DEFAULT ''::text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.mutes (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "actorHost" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "targetActorHost" character varying(255) NOT NULL,
    notifications boolean DEFAULT true NOT NULL,
    "endsAt" bigint,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.notifications (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    type character varying(255) NOT NULL,
    "sourceActorId" character varying(255) NOT NULL,
    "statusId" character varying(255),
    "followId" character varying(255),
    "isRead" boolean DEFAULT false,
    "readAt" timestamp with time zone,
    "groupKey" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    filtered boolean DEFAULT false NOT NULL,
    "reactionName" character varying(255)
);

CREATE TABLE public."oauthAccessToken" (
    id character varying(255) NOT NULL,
    token text NOT NULL,
    "clientId" character varying(255) NOT NULL,
    "sessionId" character varying(255),
    "userId" character varying(255),
    "referenceId" character varying(255),
    "refreshId" character varying(255),
    "expiresAt" timestamp with time zone NOT NULL,
    scopes text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "authorizationCodeId" character varying(255),
    resources text,
    "requestedUserInfoClaims" text,
    revoked timestamp with time zone,
    confirmation text
);

CREATE TABLE public."oauthClient" (
    id character varying(255) NOT NULL,
    "clientId" character varying(255) NOT NULL,
    "clientSecret" text,
    disabled boolean DEFAULT false,
    "skipConsent" boolean,
    "enableEndSession" boolean,
    "subjectType" character varying(255),
    scopes text,
    "userId" character varying(255),
    name character varying(255),
    uri character varying(255),
    icon character varying(255),
    contacts text,
    tos character varying(255),
    policy character varying(255),
    "softwareId" character varying(255),
    "softwareVersion" character varying(255),
    "softwareStatement" text,
    "redirectUris" text NOT NULL,
    "postLogoutRedirectUris" text,
    "tokenEndpointAuthMethod" character varying(255),
    "grantTypes" text,
    "responseTypes" text,
    public boolean,
    type character varying(255),
    "requirePKCE" boolean,
    "referenceId" character varying(255),
    metadata text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "clientDiscoveryId" character varying(255),
    "clientCredentialsScopes" text,
    "backchannelLogoutUri" character varying(255),
    "backchannelLogoutSessionRequired" boolean,
    "applicationType" character varying(255),
    jwks text,
    "jwksUri" character varying(255),
    "dpopBoundAccessTokens" boolean DEFAULT false
);

CREATE TABLE public."oauthClientAssertion" (
    id character varying(255) NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL
);

CREATE TABLE public."oauthClientResource" (
    id character varying(255) NOT NULL,
    "clientId" character varying(255) NOT NULL,
    "resourceId" character varying(255) NOT NULL,
    metadata text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public."oauthConsent" (
    id character varying(255) NOT NULL,
    "clientId" character varying(255) NOT NULL,
    "userId" character varying(255),
    "referenceId" character varying(255),
    scopes text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    resources text,
    "requestedUserInfoClaims" text
);

CREATE TABLE public."oauthRefreshToken" (
    id character varying(255) NOT NULL,
    token text NOT NULL,
    "clientId" character varying(255) NOT NULL,
    "sessionId" character varying(255),
    "userId" character varying(255) NOT NULL,
    "referenceId" character varying(255),
    "expiresAt" timestamp with time zone NOT NULL,
    revoked timestamp with time zone,
    "authTime" timestamp with time zone,
    scopes text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "authorizationCodeId" character varying(255),
    resources text,
    "requestedUserInfoClaims" text,
    "rotatedAt" timestamp with time zone,
    "rotationReplayResponse" text,
    "rotationReplayExpiresAt" timestamp with time zone,
    confirmation text
);

CREATE TABLE public."oauthResource" (
    id character varying(255) NOT NULL,
    identifier character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "accessTokenTtl" integer,
    "refreshTokenTtl" integer,
    "signingAlgorithm" character varying(255),
    "signingKeyId" character varying(255),
    "allowedScopes" text,
    "customClaims" text,
    "dpopBoundAccessTokensRequired" boolean,
    disabled boolean,
    "policyVersion" integer,
    metadata text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.passkey (
    id character varying(255) NOT NULL,
    name character varying(255),
    "publicKey" text NOT NULL,
    "userId" character varying(255) NOT NULL,
    "credentialID" text NOT NULL,
    counter integer DEFAULT 0 NOT NULL,
    "deviceType" character varying(255) NOT NULL,
    "backedUp" boolean DEFAULT false NOT NULL,
    transports character varying(255),
    aaguid character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "rpID" character varying(255)
);

CREATE TABLE public.pds_app_passwords (
    id character varying(36) NOT NULL,
    did character varying(255) NOT NULL,
    name character varying(64) NOT NULL,
    prefix character varying(4) NOT NULL,
    "passwordHash" character varying(255) NOT NULL,
    privileged boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastUsedAt" timestamp with time zone
);

CREATE TABLE public.pds_backlinks (
    did character varying(255) NOT NULL,
    collection character varying(255) NOT NULL COLLATE pg_catalog."C",
    rkey character varying(512) NOT NULL COLLATE pg_catalog."C",
    path character varying(32) NOT NULL,
    "linkTo" character varying(2048) NOT NULL
);

CREATE TABLE public.pds_blobs (
    did character varying(255) NOT NULL,
    cid character varying(255) NOT NULL,
    "mimeType" character varying(255) NOT NULL,
    size bigint NOT NULL,
    "storageKey" character varying(512) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_blocks (
    did character varying(255) NOT NULL,
    cid character varying(255) NOT NULL,
    bytes bytea NOT NULL,
    "repoRev" character varying(32) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_events (
    seq bigint NOT NULL,
    did character varying(255) NOT NULL,
    type character varying(16) NOT NULL,
    payload bytea NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public.pds_events_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.pds_events_seq_seq OWNED BY public.pds_events.seq;

CREATE TABLE public.pds_oauth_authorized_clients (
    did character varying(255) NOT NULL,
    "clientId" text NOT NULL,
    scope text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_oauth_requests (
    id character varying(64) NOT NULL,
    domain character varying(255) NOT NULL,
    "clientId" text NOT NULL,
    "clientAuth" jsonb NOT NULL,
    parameters jsonb NOT NULL,
    "dpopJkt" character varying(64) NOT NULL,
    did character varying(255),
    "codeHash" character varying(64),
    "codeExpiresAt" timestamp with time zone,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_oauth_sessions (
    id character varying(64) NOT NULL,
    did character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    "clientId" text NOT NULL,
    "clientAuth" jsonb NOT NULL,
    scope text NOT NULL,
    "dpopJkt" character varying(64) NOT NULL,
    "refreshTokenHash" character varying(64) NOT NULL,
    "refreshExpiresAt" timestamp with time zone NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastUsedAt" timestamp with time zone
);

CREATE TABLE public.pds_pending_accounts (
    "actorId" character varying(255) NOT NULL,
    did character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    handle character varying(253) NOT NULL,
    "signingKey" text NOT NULL,
    "plcOperation" text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_preferences (
    did character varying(255) NOT NULL,
    preferences text NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_record_blobs (
    did character varying(255) NOT NULL,
    "recordUri" character varying(2048) NOT NULL,
    "blobCid" character varying(255) NOT NULL
);

CREATE TABLE public.pds_records (
    did character varying(255) NOT NULL,
    collection character varying(255) NOT NULL COLLATE pg_catalog."C",
    rkey character varying(512) NOT NULL COLLATE pg_catalog."C",
    cid character varying(255) NOT NULL,
    "repoRev" character varying(32) NOT NULL,
    "indexedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_repos (
    did character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    domain character varying(255) NOT NULL,
    "signingKey" text NOT NULL,
    "signingKeyDid" character varying(255) NOT NULL,
    "rootCid" character varying(255),
    rev character varying(32),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    handle character varying(253),
    "recoveryKeyDid" character varying(255),
    "plcOperation" text,
    "kemKey" text,
    "kemKeyDid" character varying(255),
    "kemPublishedAt" timestamp with time zone
);

CREATE TABLE public.pds_session_refresh_tokens (
    jti character varying(64) NOT NULL,
    "sessionId" character varying(36) NOT NULL,
    "nextJti" character varying(64) NOT NULL,
    "graceExpiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_sessions (
    id character varying(36) NOT NULL,
    did character varying(255) NOT NULL,
    "appPasswordId" character varying(36) NOT NULL,
    "currentRefreshJti" character varying(64) NOT NULL,
    "previousRefreshJti" character varying(64),
    "previousRefreshGraceExpiresAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "refreshedAt" timestamp with time zone,
    "expiresAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.pds_space_members (
    "spaceId" bigint NOT NULL,
    "memberDid" character varying(512) NOT NULL COLLATE pg_catalog."C",
    "canRead" boolean NOT NULL,
    "canWrite" boolean NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_space_notify_registrations (
    id bigint NOT NULL,
    "spaceId" bigint NOT NULL,
    "registrationKey" character(43) NOT NULL,
    endpoint character varying(2048) NOT NULL,
    token character varying(512) NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "expiryNotified" boolean DEFAULT false NOT NULL,
    "pendingNotice" character varying(32),
    "noticeAttempts" integer DEFAULT 0 NOT NULL,
    "noticeUntil" timestamp with time zone
);

CREATE SEQUENCE public.pds_space_notify_registrations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.pds_space_notify_registrations_id_seq OWNED BY public.pds_space_notify_registrations.id;

CREATE TABLE public.pds_space_record_blobs (
    did character varying(255) NOT NULL,
    "spaceId" bigint NOT NULL,
    path character varying(830) NOT NULL COLLATE pg_catalog."C",
    "blobCid" character varying(255) NOT NULL
);

CREATE TABLE public.pds_space_record_oplog (
    "spaceId" bigint NOT NULL,
    rev character varying(32) NOT NULL,
    idx integer NOT NULL,
    collection character varying(317) NOT NULL COLLATE pg_catalog."C",
    rkey character varying(512) NOT NULL COLLATE pg_catalog."C",
    cid character varying(255),
    prev character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_space_records (
    "spaceId" bigint NOT NULL,
    did character varying(255) NOT NULL,
    path character varying(830) NOT NULL COLLATE pg_catalog."C",
    collection character varying(317) NOT NULL COLLATE pg_catalog."C",
    rkey character varying(512) NOT NULL COLLATE pg_catalog."C",
    cid character varying(255) NOT NULL,
    value bytea NOT NULL,
    "repoRev" character varying(32) NOT NULL,
    "indexedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pds_space_revoked_credentials (
    "credentialKey" character(43) NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.pds_space_writers (
    "spaceId" bigint NOT NULL,
    "writerDid" character varying(512) NOT NULL COLLATE pg_catalog."C",
    "repoRev" character varying(32) NOT NULL,
    data bytea NOT NULL,
    "spaceRev" character varying(32) NOT NULL COLLATE pg_catalog."C",
    "removedAt" timestamp with time zone
);

CREATE TABLE public.pds_spaces (
    id bigint NOT NULL,
    did character varying(255) NOT NULL,
    uri character varying(1400) NOT NULL COLLATE pg_catalog."C",
    "authorityDid" character varying(512) NOT NULL,
    "spaceType" character varying(317) NOT NULL COLLATE pg_catalog."C",
    skey character varying(512) NOT NULL COLLATE pg_catalog."C",
    policy text,
    "setHash" bytea,
    rev character varying(32),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "deletedAt" timestamp with time zone
);

CREATE SEQUENCE public.pds_spaces_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.pds_spaces_id_seq OWNED BY public.pds_spaces.id;

CREATE TABLE public.poll_answers (
    "answerId" integer NOT NULL,
    choice integer NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "statusId" character varying(255) NOT NULL
);

CREATE SEQUENCE public."poll_answers_answerId_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."poll_answers_answerId_seq" OWNED BY public.poll_answers."answerId";

CREATE TABLE public.poll_choices (
    "choiceId" integer NOT NULL,
    "statusId" character varying(255),
    title character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "totalVotes" integer DEFAULT 0 NOT NULL
);

CREATE SEQUENCE public."poll_choices_choiceId_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."poll_choices_choiceId_seq" OWNED BY public.poll_choices."choiceId";

CREATE TABLE public.poll_voters (
    id integer NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.poll_voters_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.poll_voters_id_seq OWNED BY public.poll_voters.id;

CREATE TABLE public.push_subscriptions (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    endpoint text NOT NULL,
    p256dh character varying(255) NOT NULL,
    auth character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    alerts text,
    policy character varying(255) DEFAULT 'all'::character varying NOT NULL,
    standard boolean DEFAULT true NOT NULL,
    "accessToken" text
);

CREATE TABLE public.queue_jobs (
    id character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    payload jsonb NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_retries integer DEFAULT 16 NOT NULL,
    next_run_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    status character varying(32) DEFAULT 'pending'::character varying NOT NULL,
    last_error_message text,
    last_error_stack text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    claim_token character varying(255) DEFAULT NULL::character varying
);

CREATE TABLE public."rateLimit" (
    id character varying(255) NOT NULL,
    key text NOT NULL,
    count integer NOT NULL,
    "lastRequest" bigint NOT NULL
);

CREATE TABLE public.recipients (
    id character varying(255) NOT NULL,
    "statusId" character varying(255),
    "actorId" character varying(255),
    type character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.relays (
    id character varying(255) NOT NULL,
    "inboxUrl" character varying(255) NOT NULL,
    "actorId" character varying(255),
    state character varying(255) DEFAULT 'idle'::character varying NOT NULL,
    "followActivityId" character varying(255),
    "lastError" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.remote_signature_schemes (
    domain character varying(255) NOT NULL,
    scheme character varying(16) NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.reports (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    category character varying(255) DEFAULT 'other'::character varying NOT NULL,
    comment text DEFAULT ''::text NOT NULL,
    forward boolean DEFAULT false NOT NULL,
    "statusIds" text DEFAULT '[]'::text NOT NULL,
    "ruleIds" text DEFAULT '[]'::text NOT NULL,
    "actionTaken" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "assignedActorId" character varying(255),
    "actionTakenAt" timestamp with time zone,
    "actionTakenByActorId" character varying(255),
    domain character varying(255)
);

CREATE TABLE public.scheduled_statuses (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "scheduledAt" timestamp with time zone NOT NULL,
    params text NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.search_documents (
    id character varying(320) NOT NULL,
    "entityType" character varying(32) NOT NULL,
    "entityId" character varying(255) NOT NULL,
    "documentText" text NOT NULL,
    "actorId" character varying(255),
    visibility character varying(32),
    "entityCreatedAt" timestamp with time zone,
    discoverable boolean,
    "postCount" integer,
    "lastPostAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.server_filter_keywords (
    id character varying(255) NOT NULL,
    "filterId" character varying(255) NOT NULL,
    keyword text NOT NULL,
    "wholeWord" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.server_filters (
    id character varying(255) NOT NULL,
    title character varying(255) NOT NULL,
    context text NOT NULL,
    "filterAction" character varying(255) DEFAULT 'warn'::character varying NOT NULL,
    "expiresAt" bigint,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.server_settings (
    key character varying(255) NOT NULL,
    value text NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.sessions (
    id character varying(255) NOT NULL,
    "accountId" character varying(255),
    token character varying(255),
    "expireAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "actorId" character varying(255),
    "ipAddress" text,
    "userAgent" text
);

CREATE TABLE public.status_detected_languages (
    "statusId" character varying(255) NOT NULL,
    language character varying(16) NOT NULL,
    confidence real,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.status_history (
    id integer NOT NULL,
    "statusId" character varying(255),
    data jsonb,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.status_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.status_history_id_seq OWNED BY public.status_history.id;

CREATE TABLE public.status_link_previews (
    "statusId" character varying(255) NOT NULL,
    "urlHash" character varying(64) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.status_mutes (
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.status_pins (
    "actorId" character varying(255) NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.status_quotes (
    "statusId" character varying(255) NOT NULL,
    "quotedStatusId" character varying(255) NOT NULL,
    state character varying(255) DEFAULT 'pending'::character varying NOT NULL,
    "quoteRequestId" text,
    "authorizationUri" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.status_reactions (
    "statusId" character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    url text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.statuses (
    id character varying(255) NOT NULL,
    "actorId" character varying(255),
    type character varying(255),
    reply character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    content text,
    url text,
    "urlHash" character varying(64),
    "originalStatusId" character varying(255),
    "replyHash" character varying(64),
    "applicationName" character varying(255),
    "applicationWebsite" character varying(255),
    "publicId" character varying(36),
    network character varying(16),
    "blueskyLabels" text
);

CREATE TABLE public.strava_archive_imports (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "archiveId" character varying(255) NOT NULL,
    "archiveFitnessFileId" character varying(255) NOT NULL,
    "batchId" character varying(255) NOT NULL,
    visibility character varying(255) NOT NULL,
    status character varying(255) NOT NULL,
    "nextActivityIndex" integer DEFAULT 0 NOT NULL,
    "pendingMediaActivities" text,
    "mediaAttachmentRetry" integer DEFAULT 0 NOT NULL,
    "totalActivitiesCount" integer,
    "completedActivitiesCount" integer DEFAULT 0 NOT NULL,
    "failedActivitiesCount" integer DEFAULT 0 NOT NULL,
    "firstFailureMessage" text,
    "lastError" text,
    "resolvedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.suggestion_dismissals (
    "actorId" character varying(255) NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL
);

CREATE TABLE public.tags (
    id character varying(255) NOT NULL,
    "statusId" character varying(255),
    type character varying(255),
    name character varying(255),
    value character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "nameNormalized" character varying(255)
);

CREATE TABLE public.timelines (
    id integer NOT NULL,
    "actorId" character varying(255),
    timeline character varying(255),
    "statusId" character varying(255),
    "statusActorId" character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.timelines_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.timelines_id_seq OWNED BY public.timelines.id;

CREATE TABLE public.translation_cache (
    provider character varying(191) NOT NULL,
    "sourceLanguage" character varying(16) NOT NULL,
    "targetLanguage" character varying(16) NOT NULL,
    "sourceHash" character varying(64) NOT NULL,
    content text NOT NULL,
    "detectedSourceLanguage" character varying(16),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public."twoFactor" (
    id character varying(255) NOT NULL,
    secret text NOT NULL,
    "backupCodes" text NOT NULL,
    "userId" character varying(255) NOT NULL,
    verified boolean DEFAULT false NOT NULL,
    "failedVerificationCount" integer DEFAULT 0 NOT NULL,
    "lockedUntil" timestamp with time zone
);

CREATE TABLE public.verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.wahoo_history_imports (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "providerUserId" character varying(255) NOT NULL,
    "fromDate" date NOT NULL,
    "toDate" date NOT NULL,
    "nextPage" integer DEFAULT 1 NOT NULL,
    "scanComplete" boolean DEFAULT false NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    completed integer DEFAULT 0 NOT NULL,
    failed integer DEFAULT 0 NOT NULL,
    status character varying(255) DEFAULT 'pending'::character varying NOT NULL,
    "lastError" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.wahoo_imports (
    id character varying(255) NOT NULL,
    "actorId" character varying(255) NOT NULL,
    "providerUserId" character varying(255) NOT NULL,
    "workoutId" character varying(255) NOT NULL,
    "summaryId" character varying(255),
    "summaryUpdatedAt" timestamp with time zone,
    "fitnessFileId" character varying(255),
    "statusId" character varying(255),
    "historyImportId" character varying(255),
    status character varying(255) DEFAULT 'pending'::character varying NOT NULL,
    "hadStatus" boolean DEFAULT false NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "lastError" text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE ONLY public.bookmarks ALTER COLUMN id SET DEFAULT nextval('public.bookmarks_id_seq'::regclass);

ALTER TABLE ONLY public.direct_conversation_memberships ALTER COLUMN id SET DEFAULT nextval('public.direct_conversation_memberships_id_seq'::regclass);

ALTER TABLE ONLY public.endorsements ALTER COLUMN id SET DEFAULT nextval('public.endorsements_id_seq'::regclass);

ALTER TABLE ONLY public.medias ALTER COLUMN id SET DEFAULT nextval('public.medias_id_seq'::regclass);

ALTER TABLE ONLY public.pds_events ALTER COLUMN seq SET DEFAULT nextval('public.pds_events_seq_seq'::regclass);

ALTER TABLE ONLY public.pds_space_notify_registrations ALTER COLUMN id SET DEFAULT nextval('public.pds_space_notify_registrations_id_seq'::regclass);

ALTER TABLE ONLY public.pds_spaces ALTER COLUMN id SET DEFAULT nextval('public.pds_spaces_id_seq'::regclass);

ALTER TABLE ONLY public.poll_answers ALTER COLUMN "answerId" SET DEFAULT nextval('public."poll_answers_answerId_seq"'::regclass);

ALTER TABLE ONLY public.poll_choices ALTER COLUMN "choiceId" SET DEFAULT nextval('public."poll_choices_choiceId_seq"'::regclass);

ALTER TABLE ONLY public.poll_voters ALTER COLUMN id SET DEFAULT nextval('public.poll_voters_id_seq'::regclass);

ALTER TABLE ONLY public.status_history ALTER COLUMN id SET DEFAULT nextval('public.status_history_id_seq'::regclass);

ALTER TABLE ONLY public.timelines ALTER COLUMN id SET DEFAULT nextval('public.timelines_id_seq'::regclass);

ALTER TABLE ONLY public.account_providers
    ADD CONSTRAINT "accountProviders_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public.account_archives
    ADD CONSTRAINT account_archives_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_import_items
    ADD CONSTRAINT account_import_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_imports
    ADD CONSTRAINT account_imports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_notes
    ADD CONSTRAINT account_notes_actor_target_unique UNIQUE ("actorId", "targetActorId");

ALTER TABLE ONLY public.account_notes
    ADD CONSTRAINT account_notes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_email_unique UNIQUE (email);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.actor_domain_blocks
    ADD CONSTRAINT actor_domain_blocks_actor_domain_unique UNIQUE ("actorId", domain);

ALTER TABLE ONLY public.actor_domain_blocks
    ADD CONSTRAINT actor_domain_blocks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.actor_handles
    ADD CONSTRAINT actor_handles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.actor_migrations
    ADD CONSTRAINT actor_migrations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_id_unique UNIQUE (id);

ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_publicid_unique UNIQUE ("publicId");

ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_username_domain_unique UNIQUE (username, domain);

ALTER TABLE ONLY public.announcement_reactions
    ADD CONSTRAINT announcement_reactions_pkey PRIMARY KEY ("announcementId", "actorId", name);

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_pkey PRIMARY KEY ("announcementId", "actorId");

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.billing_events
    ADD CONSTRAINT billing_events_pkey PRIMARY KEY (provider, "eventId");

ALTER TABLE ONLY public.billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_pkey PRIMARY KEY ("accountId");

ALTER TABLE ONLY public.blocks
    ADD CONSTRAINT blocks_actor_target_unique UNIQUE ("actorId", "targetActorId");

ALTER TABLE ONLY public.blocks
    ADD CONSTRAINT blocks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.blocks
    ADD CONSTRAINT blocks_uri_unique UNIQUE (uri);

ALTER TABLE ONLY public.bluesky_accounts
    ADD CONSTRAINT bluesky_accounts_did_key UNIQUE (did);

ALTER TABLE ONLY public.bluesky_accounts
    ADD CONSTRAINT "bluesky_accounts_instanceHandle_key" UNIQUE ("instanceHandle");

ALTER TABLE ONLY public.bluesky_accounts
    ADD CONSTRAINT bluesky_accounts_pkey PRIMARY KEY ("actorId");

ALTER TABLE ONLY public.bluesky_crossposts
    ADD CONSTRAINT bluesky_crossposts_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.bluesky_crossposts
    ADD CONSTRAINT bluesky_crossposts_uri_key UNIQUE (uri);

ALTER TABLE ONLY public.bluesky_follows
    ADD CONSTRAINT bluesky_follows_pkey PRIMARY KEY ("actorId", "targetActorId");

ALTER TABLE ONLY public.bluesky_interactions
    ADD CONSTRAINT bluesky_interactions_pkey PRIMARY KEY ("actorId", "statusId", kind);

ALTER TABLE ONLY public.bluesky_oauth_states
    ADD CONSTRAINT bluesky_oauth_states_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.bluesky_post_edits
    ADD CONSTRAINT bluesky_post_edits_pkey PRIMARY KEY (uri);

ALTER TABLE ONLY public.bluesky_profile_merges
    ADD CONSTRAINT "bluesky_profile_merges_blueskyActorId_key" UNIQUE ("blueskyActorId");

ALTER TABLE ONLY public.bluesky_profile_merges
    ADD CONSTRAINT bluesky_profile_merges_pkey PRIMARY KEY ("apActorId");

ALTER TABLE ONLY public.bluesky_record_tombstones
    ADD CONSTRAINT bluesky_record_tombstones_pkey PRIMARY KEY (uri);

ALTER TABLE ONLY public.bluesky_records
    ADD CONSTRAINT bluesky_records_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.bluesky_records
    ADD CONSTRAINT bluesky_records_uri_key UNIQUE (uri);

ALTER TABLE ONLY public.bluesky_reply_writes
    ADD CONSTRAINT bluesky_reply_writes_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.bluesky_reply_writes
    ADD CONSTRAINT bluesky_reply_writes_uri_key UNIQUE (uri);

ALTER TABLE ONLY public.bluesky_sessions
    ADD CONSTRAINT bluesky_sessions_pkey PRIMARY KEY (did);

ALTER TABLE ONLY public.bookmark_folders
    ADD CONSTRAINT bookmark_folders_actor_name_unique UNIQUE ("actorId", name);

ALTER TABLE ONLY public.bookmark_folders
    ADD CONSTRAINT bookmark_folders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bookmarks
    ADD CONSTRAINT bookmarks_actor_status_unique UNIQUE ("actorId", "statusId");

ALTER TABLE ONLY public.bookmarks
    ADD CONSTRAINT bookmarks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bulk_import_rows
    ADD CONSTRAINT bulk_import_rows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bulk_imports
    ADD CONSTRAINT bulk_imports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.counters
    ADD CONSTRAINT counters_tmp_new_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public."customEmojis"
    ADD CONSTRAINT "customEmojis_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."customEmojis"
    ADD CONSTRAINT customemojis_shortcode_unique UNIQUE (shortcode);

ALTER TABLE ONLY public.dead_letter_jobs
    ADD CONSTRAINT dead_letter_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.deleted_attachment_media
    ADD CONSTRAINT deleted_attachment_media_pkey PRIMARY KEY ("attachmentId");

ALTER TABLE ONLY public.delivery_inbox_failures
    ADD CONSTRAINT delivery_inbox_failures_pkey PRIMARY KEY (inbox);

ALTER TABLE ONLY public.direct_conversation_memberships
    ADD CONSTRAINT direct_conversation_memberships_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.direct_conversation_participants
    ADD CONSTRAINT direct_conversation_participants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.direct_conversation_statuses
    ADD CONSTRAINT direct_conversation_statuses_pkey PRIMARY KEY ("conversationId", "statusId");

ALTER TABLE ONLY public.direct_conversations
    ADD CONSTRAINT direct_conversations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.direct_conversation_memberships
    ADD CONSTRAINT direct_membership_actor_conversation UNIQUE ("actorId", "conversationId");

ALTER TABLE ONLY public.direct_conversation_participants
    ADD CONSTRAINT direct_participant_conversation_actor UNIQUE ("conversationId", "actorId");

ALTER TABLE ONLY public.domain_federation_rules
    ADD CONSTRAINT domain_federation_rules_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.domain_federation_rules
    ADD CONSTRAINT domain_federation_rules_type_domain_unique UNIQUE (type, domain);

ALTER TABLE ONLY public.domains
    ADD CONSTRAINT domains_domain_key UNIQUE (domain);

ALTER TABLE ONLY public.domains
    ADD CONSTRAINT domains_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.endorsements
    ADD CONSTRAINT endorsements_actor_target_unique UNIQUE ("actorId", "targetActorId");

ALTER TABLE ONLY public.endorsements
    ADD CONSTRAINT endorsements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.featured_tags
    ADD CONSTRAINT featured_tags_actor_name_unique UNIQUE ("actorId", "nameNormalized");

ALTER TABLE ONLY public.featured_tags
    ADD CONSTRAINT featured_tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.federated_timeline
    ADD CONSTRAINT federated_timeline_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.filter_keywords
    ADD CONSTRAINT filter_keywords_filter_keyword_unique UNIQUE ("filterId", keyword);

ALTER TABLE ONLY public.filter_keywords
    ADD CONSTRAINT filter_keywords_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.filter_statuses
    ADD CONSTRAINT filter_statuses_filter_status_unique UNIQUE ("filterId", "statusId");

ALTER TABLE ONLY public.filter_statuses
    ADD CONSTRAINT filter_statuses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.filters
    ADD CONSTRAINT filters_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_best_efforts
    ADD CONSTRAINT fitness_best_efforts_pkey PRIMARY KEY ("fitnessFileId", kind, key);

ALTER TABLE ONLY public.fitness_file_loads
    ADD CONSTRAINT fitness_file_loads_pkey PRIMARY KEY ("fitnessFileId");

ALTER TABLE ONLY public.fitness_file_route_data
    ADD CONSTRAINT fitness_file_route_data_pkey PRIMARY KEY ("fitnessFileId");

ALTER TABLE ONLY public.fitness_file_routes
    ADD CONSTRAINT fitness_file_routes_pkey PRIMARY KEY ("fitnessFileId");

ALTER TABLE ONLY public.fitness_files
    ADD CONSTRAINT fitness_files_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_gear_component_periods
    ADD CONSTRAINT fitness_gear_component_periods_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_gear_component_periods
    ADD CONSTRAINT fitness_gear_component_periods_sequence_unique UNIQUE ("componentId", "installSequence");

ALTER TABLE ONLY public.fitness_gear_components
    ADD CONSTRAINT fitness_gear_components_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_gears
    ADD CONSTRAINT fitness_gears_actor_device_key_unique UNIQUE ("actorId", "deviceKey");

ALTER TABLE ONLY public.fitness_gears
    ADD CONSTRAINT fitness_gears_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_import_locks
    ADD CONSTRAINT fitness_import_locks_pkey PRIMARY KEY ("lockKey");

ALTER TABLE ONLY public.fitness_planned_routes
    ADD CONSTRAINT fitness_planned_routes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_route_heatmap_pyramids
    ADD CONSTRAINT fitness_route_heatmap_pyramids_actor_variant_unique UNIQUE ("actorId", "variantKey");

ALTER TABLE ONLY public.fitness_route_heatmap_pyramids
    ADD CONSTRAINT fitness_route_heatmap_pyramids_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_route_heatmap_region_names
    ADD CONSTRAINT fitness_route_heatmap_region_names_pkey PRIMARY KEY ("actorId", region);

ALTER TABLE ONLY public.fitness_route_heatmap_tiles
    ADD CONSTRAINT fitness_route_heatmap_tiles_pkey PRIMARY KEY ("pyramidId", "tileKey");

ALTER TABLE ONLY public.fitness_route_heatmaps
    ADD CONSTRAINT fitness_route_heatmaps_actorid_activitytypekey_periodtype_perio UNIQUE ("actorId", "activityTypeKey", "periodType", "periodKey", region);

ALTER TABLE ONLY public.fitness_route_heatmaps
    ADD CONSTRAINT fitness_route_heatmaps_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_route_heatmaps
    ADD CONSTRAINT fitness_route_heatmaps_sharetoken_unique UNIQUE ("shareToken");

ALTER TABLE ONLY public.fitness_settings
    ADD CONSTRAINT fitness_settings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.fitness_threshold_history
    ADD CONSTRAINT fitness_threshold_history_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.followed_tags
    ADD CONSTRAINT followed_tags_actor_name_unique UNIQUE ("actorId", "nameNormalized");

ALTER TABLE ONLY public.followed_tags
    ADD CONSTRAINT followed_tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT follows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.gallery_album_items
    ADD CONSTRAINT gallery_album_items_pkey PRIMARY KEY ("albumId", "mediaId");

ALTER TABLE ONLY public.gallery_albums
    ADD CONSTRAINT gallery_albums_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.gallery_gears
    ADD CONSTRAINT gallery_gears_actor_device_key_unique UNIQUE ("actorId", "deviceKey");

ALTER TABLE ONLY public.gallery_gears
    ADD CONSTRAINT gallery_gears_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.gallery_lookup_cache
    ADD CONSTRAINT gallery_lookup_cache_pkey PRIMARY KEY (kind, key);

ALTER TABLE ONLY public.gallery_settings
    ADD CONSTRAINT gallery_settings_pkey PRIMARY KEY ("actorId");

ALTER TABLE ONLY public.held_posts
    ADD CONSTRAINT held_posts_actor_idempotency_key_unique UNIQUE ("actorId", "idempotencyKey");

ALTER TABLE ONLY public.held_posts
    ADD CONSTRAINT held_posts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY ("actorId", key);

ALTER TABLE ONLY public.instance_rules
    ADD CONSTRAINT instance_rules_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.jwks
    ADD CONSTRAINT jwks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kysely_migration_lock
    ADD CONSTRAINT kysely_migration_lock_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kysely_migration
    ADD CONSTRAINT kysely_migration_pkey PRIMARY KEY (name);

ALTER TABLE ONLY public.likes
    ADD CONSTRAINT likes_pkey PRIMARY KEY ("statusId", "actorId");

ALTER TABLE ONLY public.link_previews
    ADD CONSTRAINT link_previews_pkey PRIMARY KEY ("urlHash");

ALTER TABLE ONLY public.list_accounts
    ADD CONSTRAINT list_accounts_list_target_unique UNIQUE ("listId", "targetActorId");

ALTER TABLE ONLY public.list_accounts
    ADD CONSTRAINT list_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lists
    ADD CONSTRAINT lists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.markers
    ADD CONSTRAINT markers_actor_timeline_unique UNIQUE ("actorId", timeline);

ALTER TABLE ONLY public.markers
    ADD CONSTRAINT markers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.media_checks
    ADD CONSTRAINT media_checks_pkey PRIMARY KEY (path);

ALTER TABLE ONLY public.media_edit_files
    ADD CONSTRAINT media_edit_files_media_slot_unique UNIQUE ("mediaId", slot);

ALTER TABLE ONLY public.media_edit_files
    ADD CONSTRAINT media_edit_files_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.medias
    ADD CONSTRAINT medias_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.moderation_actions
    ADD CONSTRAINT moderation_actions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mutes
    ADD CONSTRAINT mutes_actor_target_unique UNIQUE ("actorId", "targetActorId");

ALTER TABLE ONLY public.mutes
    ADD CONSTRAINT mutes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthClientAssertion"
    ADD CONSTRAINT "oauthClientAssertion_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthClientResource"
    ADD CONSTRAINT "oauthClientResource_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthClient"
    ADD CONSTRAINT "oauthClient_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthConsent"
    ADD CONSTRAINT "oauthConsent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthResource"
    ADD CONSTRAINT "oauthResource_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT oauthaccesstoken_token_unique UNIQUE (token);

ALTER TABLE ONLY public."oauthClient"
    ADD CONSTRAINT oauthclient_clientid_unique UNIQUE ("clientId");

ALTER TABLE ONLY public."oauthRefreshToken"
    ADD CONSTRAINT oauthrefreshtoken_token_unique UNIQUE (token);

ALTER TABLE ONLY public."oauthResource"
    ADD CONSTRAINT oauthresource_identifier_unique UNIQUE (identifier);

ALTER TABLE ONLY public.passkey
    ADD CONSTRAINT passkey_credentialid_unique UNIQUE ("credentialID");

ALTER TABLE ONLY public.passkey
    ADD CONSTRAINT passkey_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_app_passwords
    ADD CONSTRAINT pds_app_passwords_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_backlinks
    ADD CONSTRAINT pds_backlinks_pkey PRIMARY KEY (did, collection, rkey, path);

ALTER TABLE ONLY public.pds_blobs
    ADD CONSTRAINT pds_blobs_pkey PRIMARY KEY (did, cid);

ALTER TABLE ONLY public.pds_blocks
    ADD CONSTRAINT pds_blocks_pkey PRIMARY KEY (did, cid);

ALTER TABLE ONLY public.pds_events
    ADD CONSTRAINT pds_events_pkey PRIMARY KEY (seq);

ALTER TABLE ONLY public.pds_oauth_authorized_clients
    ADD CONSTRAINT pds_oauth_authorized_clients_pkey PRIMARY KEY (did, "clientId");

ALTER TABLE ONLY public.pds_oauth_requests
    ADD CONSTRAINT "pds_oauth_requests_codeHash_key" UNIQUE ("codeHash");

ALTER TABLE ONLY public.pds_oauth_requests
    ADD CONSTRAINT pds_oauth_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_oauth_sessions
    ADD CONSTRAINT pds_oauth_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_oauth_sessions
    ADD CONSTRAINT "pds_oauth_sessions_refreshTokenHash_key" UNIQUE ("refreshTokenHash");

ALTER TABLE ONLY public.pds_pending_accounts
    ADD CONSTRAINT pds_pending_accounts_did_key UNIQUE (did);

ALTER TABLE ONLY public.pds_pending_accounts
    ADD CONSTRAINT pds_pending_accounts_handle_key UNIQUE (handle);

ALTER TABLE ONLY public.pds_pending_accounts
    ADD CONSTRAINT pds_pending_accounts_pkey PRIMARY KEY ("actorId");

ALTER TABLE ONLY public.pds_preferences
    ADD CONSTRAINT pds_preferences_pkey PRIMARY KEY (did);

ALTER TABLE ONLY public.pds_record_blobs
    ADD CONSTRAINT pds_record_blobs_pkey PRIMARY KEY (did, "recordUri", "blobCid");

ALTER TABLE ONLY public.pds_records
    ADD CONSTRAINT pds_records_pkey PRIMARY KEY (did, collection, rkey);

ALTER TABLE ONLY public.pds_repos
    ADD CONSTRAINT "pds_repos_actorId_key" UNIQUE ("actorId");

ALTER TABLE ONLY public.pds_repos
    ADD CONSTRAINT pds_repos_pkey PRIMARY KEY (did);

ALTER TABLE ONLY public.pds_session_refresh_tokens
    ADD CONSTRAINT pds_session_refresh_tokens_pkey PRIMARY KEY (jti);

ALTER TABLE ONLY public.pds_sessions
    ADD CONSTRAINT "pds_sessions_currentRefreshJti_key" UNIQUE ("currentRefreshJti");

ALTER TABLE ONLY public.pds_sessions
    ADD CONSTRAINT pds_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_space_members
    ADD CONSTRAINT pds_space_members_pkey PRIMARY KEY ("spaceId", "memberDid");

ALTER TABLE ONLY public.pds_space_notify_registrations
    ADD CONSTRAINT pds_space_notify_registrations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pds_space_notify_registrations
    ADD CONSTRAINT pds_space_notify_registrations_space_registration_key UNIQUE ("spaceId", "registrationKey");

ALTER TABLE ONLY public.pds_space_record_blobs
    ADD CONSTRAINT pds_space_record_blobs_pkey PRIMARY KEY ("spaceId", path, "blobCid");

ALTER TABLE ONLY public.pds_space_record_oplog
    ADD CONSTRAINT pds_space_record_oplog_pkey PRIMARY KEY ("spaceId", rev, idx);

ALTER TABLE ONLY public.pds_space_records
    ADD CONSTRAINT pds_space_records_pkey PRIMARY KEY ("spaceId", path);

ALTER TABLE ONLY public.pds_space_revoked_credentials
    ADD CONSTRAINT pds_space_revoked_credentials_pkey PRIMARY KEY ("credentialKey");

ALTER TABLE ONLY public.pds_space_writers
    ADD CONSTRAINT pds_space_writers_pkey PRIMARY KEY ("spaceId", "writerDid");

ALTER TABLE ONLY public.pds_spaces
    ADD CONSTRAINT pds_spaces_did_uri_key UNIQUE (did, uri);

ALTER TABLE ONLY public.pds_spaces
    ADD CONSTRAINT pds_spaces_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poll_answers
    ADD CONSTRAINT poll_answers_pkey PRIMARY KEY ("answerId");

ALTER TABLE ONLY public.poll_choices
    ADD CONSTRAINT poll_choices_pkey PRIMARY KEY ("choiceId");

ALTER TABLE ONLY public.poll_voters
    ADD CONSTRAINT poll_voters_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.poll_voters
    ADD CONSTRAINT poll_voters_statusid_actorid_unique UNIQUE ("statusId", "actorId");

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_unique UNIQUE (endpoint);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.queue_jobs
    ADD CONSTRAINT queue_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public."rateLimit"
    ADD CONSTRAINT "rateLimit_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public.recipients
    ADD CONSTRAINT recipients_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.relays
    ADD CONSTRAINT relays_inboxurl_unique UNIQUE ("inboxUrl");

ALTER TABLE ONLY public.relays
    ADD CONSTRAINT relays_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.remote_signature_schemes
    ADD CONSTRAINT remote_signature_schemes_pkey PRIMARY KEY (domain);

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scheduled_statuses
    ADD CONSTRAINT scheduled_statuses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.search_documents
    ADD CONSTRAINT search_documents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_filter_keywords
    ADD CONSTRAINT server_filter_keywords_filter_keyword_unique UNIQUE ("filterId", keyword);

ALTER TABLE ONLY public.server_filter_keywords
    ADD CONSTRAINT server_filter_keywords_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_filters
    ADD CONSTRAINT server_filters_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_settings
    ADD CONSTRAINT server_settings_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.status_detected_languages
    ADD CONSTRAINT status_detected_languages_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.status_history
    ADD CONSTRAINT status_history_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.status_link_previews
    ADD CONSTRAINT status_link_previews_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.status_mutes
    ADD CONSTRAINT status_mutes_pkey PRIMARY KEY ("actorId", "statusId");

ALTER TABLE ONLY public.status_pins
    ADD CONSTRAINT status_pins_pkey PRIMARY KEY ("actorId", "statusId");

ALTER TABLE ONLY public.status_quotes
    ADD CONSTRAINT status_quotes_pkey PRIMARY KEY ("statusId");

ALTER TABLE ONLY public.status_reactions
    ADD CONSTRAINT status_reactions_pkey PRIMARY KEY ("statusId", "actorId", name);

ALTER TABLE ONLY public.statuses
    ADD CONSTRAINT statuses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.statuses
    ADD CONSTRAINT statuses_publicid_unique UNIQUE ("publicId");

ALTER TABLE ONLY public.strava_archive_imports
    ADD CONSTRAINT strava_archive_imports_archiveid_unique UNIQUE ("archiveId");

ALTER TABLE ONLY public.strava_archive_imports
    ADD CONSTRAINT strava_archive_imports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.suggestion_dismissals
    ADD CONSTRAINT suggestion_dismissals_pkey PRIMARY KEY ("actorId", "targetActorId");

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.timelines
    ADD CONSTRAINT "timelines_actorId_timeline_statusId_unique" UNIQUE ("actorId", timeline, "statusId");

ALTER TABLE ONLY public.timelines
    ADD CONSTRAINT timelines_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.translation_cache
    ADD CONSTRAINT translation_cache_pkey PRIMARY KEY (provider, "sourceLanguage", "targetLanguage", "sourceHash");

ALTER TABLE ONLY public."twoFactor"
    ADD CONSTRAINT "twoFactor_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."twoFactor"
    ADD CONSTRAINT twofactor_userid_unique UNIQUE ("userId");

ALTER TABLE ONLY public.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wahoo_history_imports
    ADD CONSTRAINT wahoo_history_imports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wahoo_imports
    ADD CONSTRAINT wahoo_imports_actorid_provideruserid_workoutid_unique UNIQUE ("actorId", "providerUserId", "workoutId");

ALTER TABLE ONLY public.wahoo_imports
    ADD CONSTRAINT wahoo_imports_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX account_archives_account_active_idx ON public.account_archives USING btree ("accountId") WHERE (((status)::text = 'queued'::text) OR ((status)::text = 'running'::text));

CREATE INDEX account_archives_account_created_idx ON public.account_archives USING btree ("accountId", "createdAt");

CREATE INDEX account_archives_expires_idx ON public.account_archives USING btree (status, "expiresAt");

CREATE INDEX account_archives_heartbeat_idx ON public.account_archives USING btree (status, "heartbeatAt");

CREATE UNIQUE INDEX account_import_items_actor_source_unique ON public.account_import_items USING btree ("actorId", kind, "sourceId");

CREATE INDEX account_import_items_import_state_position_idx ON public.account_import_items USING btree ("importId", state, "position");

CREATE INDEX account_imports_account_started_idx ON public.account_imports USING btree ("accountId", "startedAt");

CREATE UNIQUE INDEX account_imports_actor_active_idx ON public.account_imports USING btree ("actorId") WHERE (((status)::text = 'queued'::text) OR ((status)::text = 'running'::text));

CREATE INDEX account_imports_actor_created_idx ON public.account_imports USING btree ("actorId", "createdAt");

CREATE INDEX "account_providers_accountId_provider_providerId_idx" ON public.account_providers USING btree ("accountId", provider, "providerId");

CREATE INDEX "accountsIndex" ON public.accounts USING btree (email, "createdAt", "updatedAt");

CREATE INDEX accounts_signupdomain_createdat_index ON public.accounts USING btree ("signUpDomain", "createdAt");

CREATE INDEX actor_domain_blocks_actor_created ON public.actor_domain_blocks USING btree ("actorId", "createdAt");

CREATE INDEX "actor_handles_actorId_replacedAt_idx" ON public.actor_handles USING btree ("actorId", "replacedAt");

CREATE UNIQUE INDEX actor_handles_lower_username_domain_unique ON public.actor_handles USING btree (lower((username)::text), domain);

CREATE INDEX actor_migrations_actor_created_idx ON public.actor_migrations USING btree ("actorId", "createdAt");

CREATE INDEX "actorsIndex" ON public.actors USING btree (username, "createdAt", "updatedAt");

CREATE INDEX "actors_accountId_idx" ON public.actors USING btree ("accountId");

CREATE INDEX actors_domain_last_status_at_idx ON public.actors USING btree (domain, "lastStatusAt");

CREATE INDEX actors_local_idx ON public.actors USING btree (id) WHERE ("privateKey" IS NOT NULL);

CREATE INDEX actors_lower_username_domain_idx ON public.actors USING btree (lower((username)::text), domain);

CREATE INDEX "attachmentsIndex" ON public.attachments USING btree ("statusId", "createdAt", "updatedAt");

CREATE INDEX "attachments_actorId_idx" ON public.attachments USING btree ("actorId");

CREATE INDEX "attachments_mediaId_idx" ON public.attachments USING btree ("mediaId");

CREATE INDEX billing_events_account_id_created_at_idx ON public.billing_events USING btree ("accountId", "createdAt");

CREATE INDEX billing_subscriptions_lapsed_at_idx ON public.billing_subscriptions USING btree ("lapsedAt");

CREATE UNIQUE INDEX billing_subscriptions_provider_subscription_unique ON public.billing_subscriptions USING btree (provider, "providerSubscriptionId");

CREATE INDEX blocks_actor_created ON public.blocks USING btree ("actorId", "createdAt");

CREATE INDEX blocks_target ON public.blocks USING btree ("targetActorId");

CREATE INDEX bluesky_crossposts_actor_idx ON public.bluesky_crossposts USING btree ("actorId");

CREATE INDEX bluesky_follows_target_idx ON public.bluesky_follows USING btree ("targetActorId");

CREATE INDEX bluesky_interactions_status_idx ON public.bluesky_interactions USING btree ("statusId");

CREATE INDEX bluesky_oauth_states_expires_at_idx ON public.bluesky_oauth_states USING btree ("expiresAt");

CREATE INDEX bluesky_post_edits_actor_idx ON public.bluesky_post_edits USING btree ("actorId");

CREATE INDEX bluesky_post_edits_state_updated_idx ON public.bluesky_post_edits USING btree (state, "updatedAt");

CREATE INDEX bluesky_post_edits_status_idx ON public.bluesky_post_edits USING btree ("statusId");

CREATE INDEX bluesky_reply_writes_actor_idx ON public.bluesky_reply_writes USING btree ("actorId");

CREATE INDEX bluesky_reply_writes_state_updated_idx ON public.bluesky_reply_writes USING btree (state, "updatedAt");

CREATE INDEX bookmark_folders_actor_created ON public.bookmark_folders USING btree ("actorId", "createdAt");

CREATE INDEX bookmarks_actor_created_id ON public.bookmarks USING btree ("actorId", "createdAt", id);

CREATE INDEX bookmarks_actor_folder_created_id ON public.bookmarks USING btree ("actorId", "folderId", "createdAt", id);

CREATE INDEX bookmarks_actor_source_status ON public.bookmarks USING btree ("actorId", "sourceStatusId");

CREATE INDEX bookmarks_status ON public.bookmarks USING btree ("statusId");

CREATE UNIQUE INDEX bulk_import_rows_import_row_unique ON public.bulk_import_rows USING btree ("importId", "rowIndex");

CREATE INDEX bulk_import_rows_import_state_idx ON public.bulk_import_rows USING btree ("importId", state);

CREATE INDEX bulk_imports_actor_created_idx ON public.bulk_imports USING btree ("actorId", "createdAt");

CREATE INDEX bulk_imports_actor_state_idx ON public.bulk_imports USING btree ("actorId", state);

CREATE INDEX "countersIndex" ON public.counters USING btree (id, "createdAt", "updatedAt");

CREATE INDEX counters_bucket_hour_index ON public.counters USING btree ("bucketHour");

CREATE INDEX dead_letter_jobs_created_at_idx ON public.dead_letter_jobs USING btree (created_at);

CREATE INDEX dead_letter_jobs_job_name_idx ON public.dead_letter_jobs USING btree (job_name);

CREATE INDEX dead_letter_jobs_status_idx ON public.dead_letter_jobs USING btree (status);

CREATE INDEX "deleted_attachment_media_actorId_idx" ON public.deleted_attachment_media USING btree ("actorId");

CREATE INDEX "deleted_attachment_media_createdAt_idx" ON public.deleted_attachment_media USING btree ("createdAt");

CREATE INDEX delivery_inbox_failures_domain_idx ON public.delivery_inbox_failures USING btree (domain);

CREATE INDEX direct_conversation_status ON public.direct_conversation_statuses USING btree ("statusId");

CREATE INDEX direct_conversation_statuses_order ON public.direct_conversation_statuses USING btree ("conversationId", "createdAt", "statusId");

CREATE INDEX direct_conversations_root_status ON public.direct_conversations USING btree ("rootStatusId");

CREATE INDEX direct_membership_actor_visible ON public.direct_conversation_memberships USING btree ("actorId", "hiddenAt", "lastStatusCreatedAt", id);

CREATE INDEX direct_membership_last_status ON public.direct_conversation_memberships USING btree ("lastStatusId");

CREATE INDEX direct_participant_actor ON public.direct_conversation_participants USING btree ("actorId");

CREATE INDEX domain_federation_rules_source_idx ON public.domain_federation_rules USING btree (source);

CREATE INDEX domain_federation_rules_type_idx ON public.domain_federation_rules USING btree (type, "createdAt");

CREATE INDEX domains_status_idx ON public.domains USING btree (status);

CREATE INDEX "emailChangeCodeIndex" ON public.accounts USING btree ("emailChangeCode");

CREATE INDEX featured_tags_name ON public.featured_tags USING btree ("nameNormalized");

CREATE INDEX federated_timeline_status_actor_id ON public.federated_timeline USING btree ("statusActorId");

CREATE INDEX filter_keywords_filter_id ON public.filter_keywords USING btree ("filterId");

CREATE INDEX filter_statuses_filter_id ON public.filter_statuses USING btree ("filterId");

CREATE INDEX filters_actor_created ON public.filters USING btree ("actorId", "createdAt");

CREATE INDEX fitness_best_efforts_actor_kind_key_date_idx ON public.fitness_best_efforts USING btree ("actorId", kind, key, "activityDate");

CREATE INDEX fitness_file_loads_actor_date_idx ON public.fitness_file_loads USING btree ("actorId", "activityDate");

CREATE INDEX fitness_file_route_data_actor_id_idx ON public.fitness_file_route_data USING btree ("actorId");

CREATE INDEX fitness_file_routes_actor_id_idx ON public.fitness_file_routes USING btree ("actorId");

CREATE INDEX fitness_file_routes_actor_lat_idx ON public.fitness_file_routes USING btree ("actorId", "minLat", "maxLat");

CREATE INDEX fitness_files_actor_created_idx ON public.fitness_files USING btree ("actorId", "createdAt");

CREATE INDEX fitness_files_actor_id_idx ON public.fitness_files USING btree ("actorId");

CREATE INDEX fitness_files_device_gear_id_idx ON public.fitness_files USING btree ("deviceGearId");

CREATE INDEX fitness_files_gear_id_idx ON public.fitness_files USING btree ("gearId");

CREATE INDEX fitness_files_import_batch_id_idx ON public.fitness_files USING btree ("importBatchId");

CREATE INDEX fitness_files_status_id_idx ON public.fitness_files USING btree ("statusId");

CREATE INDEX fitness_gear_component_periods_component_id_idx ON public.fitness_gear_component_periods USING btree ("componentId");

CREATE INDEX fitness_gear_components_gear_id_idx ON public.fitness_gear_components USING btree ("gearId");

CREATE INDEX fitness_gears_actor_id_idx ON public.fitness_gears USING btree ("actorId");

CREATE INDEX fitness_import_locks_expiresat_index ON public.fitness_import_locks USING btree ("expiresAt");

CREATE INDEX fitness_planned_routes_actor_updated_idx ON public.fitness_planned_routes USING btree ("actorId", "updatedAt");

CREATE UNIQUE INDEX fitness_planned_routes_sharetoken_unique ON public.fitness_planned_routes USING btree ("shareToken");

CREATE INDEX fitness_route_heatmap_tiles_actor_idx ON public.fitness_route_heatmap_tiles USING btree ("actorId");

CREATE INDEX fitness_route_heatmap_tiles_pyramid_version_idx ON public.fitness_route_heatmap_tiles USING btree ("pyramidId", version);

CREATE INDEX fitness_route_heatmap_tiles_pyramid_z_x_y_idx ON public.fitness_route_heatmap_tiles USING btree ("pyramidId", z, x, y);

CREATE INDEX fitness_route_heatmaps_actorid_periodtype_index ON public.fitness_route_heatmaps USING btree ("actorId", "periodType");

CREATE INDEX fitness_route_heatmaps_actorid_status_index ON public.fitness_route_heatmaps USING btree ("actorId", status);

CREATE INDEX fitness_settings_idx ON public.fitness_settings USING btree ("actorId", "serviceType", "deletedAt");

CREATE UNIQUE INDEX fitness_settings_unique_active ON public.fitness_settings USING btree ("actorId", "serviceType") WHERE ("deletedAt" IS NULL);

CREATE UNIQUE INDEX fitness_settings_wahoo_active_binding_uidx ON public.fitness_settings USING btree ("wahooWebhookTokenHash", "providerUserId") WHERE ((("serviceType")::text = 'wahoo'::text) AND ("deletedAt" IS NULL) AND ("wahooWebhookTokenHash" IS NOT NULL) AND ("providerUserId" IS NOT NULL));

CREATE INDEX fitness_settings_webhook_token_idx ON public.fitness_settings USING btree ("webhookToken");

CREATE UNIQUE INDEX fitness_threshold_history_actor_effective_unique ON public.fitness_threshold_history USING btree ("actorId", "effectiveFrom");

CREATE INDEX followed_tags_name ON public.followed_tags USING btree ("nameNormalized");

CREATE INDEX "followsIndex" ON public.follows USING btree ("actorId", "actorHost", "targetActorId", "targetActorHost", status, "createdAt", "updatedAt");

CREATE INDEX gallery_album_items_media_idx ON public.gallery_album_items USING btree ("mediaId");

CREATE INDEX gallery_albums_actor_updated_idx ON public.gallery_albums USING btree ("actorId", "updatedAt");

CREATE INDEX gallery_gears_actor_id_idx ON public.gallery_gears USING btree ("actorId");

CREATE INDEX gallery_lookup_cache_expires_at_idx ON public.gallery_lookup_cache USING btree ("expiresAt");

CREATE INDEX held_posts_actor_created_id ON public.held_posts USING btree ("actorId", "createdAt", id);

CREATE INDEX held_posts_state_created_id ON public.held_posts USING btree (state, "createdAt", id);

CREATE INDEX idempotency_keys_created ON public.idempotency_keys USING btree ("createdAt");

CREATE INDEX idempotency_keys_status ON public.idempotency_keys USING btree ("statusId");

CREATE INDEX likes_actor_created_at_status_idx ON public.likes USING btree ("actorId", "createdAt", "statusId");

CREATE INDEX link_previews_status_updated_idx ON public.link_previews USING btree ("fetchStatus", "updatedAt");

CREATE INDEX list_accounts_target ON public.list_accounts USING btree ("targetActorId");

CREATE INDEX lists_actor_created ON public.lists USING btree ("actorId", "createdAt");

CREATE INDEX media_checks_media_id ON public.media_checks USING btree ("mediaId");

CREATE INDEX media_edit_files_actor_id_idx ON public.media_edit_files USING btree ("actorId");

CREATE INDEX "medias_accountId_originalMimeType_idx" ON public.medias USING btree ("accountId", "originalMimeType");

CREATE INDEX "medias_actorId_createdAt_idx" ON public.medias USING btree ("actorId", "createdAt");

CREATE INDEX "medias_actorId_originalMimeType_idx" ON public.medias USING btree ("actorId", "originalMimeType");

CREATE INDEX "medias_actorId_sortAt_id_idx" ON public.medias USING btree ("actorId", "sortAt", id);

CREATE INDEX moderation_actions_report_idx ON public.moderation_actions USING btree ("reportId");

CREATE INDEX moderation_actions_target_idx ON public.moderation_actions USING btree ("targetActorId", "createdAt");

CREATE INDEX mutes_actor_created ON public.mutes USING btree ("actorId", "createdAt");

CREATE INDEX mutes_target ON public.mutes USING btree ("targetActorId");

CREATE INDEX notifications_actor_created ON public.notifications USING btree ("actorId", "createdAt");

CREATE INDEX notifications_actor_filtered ON public.notifications USING btree ("actorId", filtered, "createdAt");

CREATE INDEX notifications_actor_unread ON public.notifications USING btree ("actorId", "isRead", "createdAt");

CREATE INDEX notifications_follow_id ON public.notifications USING btree ("followId");

CREATE INDEX notifications_group_key ON public.notifications USING btree ("groupKey", "createdAt");

CREATE INDEX notifications_status_id ON public.notifications USING btree ("statusId");

CREATE INDEX oauth_client_reference_id_idx ON public."oauthClient" USING btree ("referenceId");

CREATE INDEX passkey_userid_index ON public.passkey USING btree ("userId");

CREATE INDEX passkey_userid_rpid_index ON public.passkey USING btree ("userId", "rpID");

CREATE INDEX "passwordResetCodeIndex" ON public.accounts USING btree ("passwordResetCode");

CREATE UNIQUE INDEX pds_app_passwords_did_name_unique ON public.pds_app_passwords USING btree (did, name);

CREATE INDEX pds_app_passwords_did_prefix_idx ON public.pds_app_passwords USING btree (did, prefix);

CREATE INDEX pds_backlinks_did_collection_path_link_to_idx ON public.pds_backlinks USING btree (did, collection, path, "linkTo");

CREATE INDEX pds_blocks_did_repo_rev_idx ON public.pds_blocks USING btree (did, "repoRev");

CREATE INDEX pds_events_created_at_idx ON public.pds_events USING btree ("createdAt");

CREATE INDEX pds_events_did_seq_idx ON public.pds_events USING btree (did, seq);

CREATE INDEX pds_oauth_requests_expires_at_idx ON public.pds_oauth_requests USING btree ("expiresAt");

CREATE INDEX pds_oauth_sessions_did_idx ON public.pds_oauth_sessions USING btree (did);

CREATE INDEX pds_oauth_sessions_expires_at_idx ON public.pds_oauth_sessions USING btree ("expiresAt");

CREATE INDEX pds_record_blobs_did_blob_cid_idx ON public.pds_record_blobs USING btree (did, "blobCid");

CREATE INDEX pds_records_did_repo_rev_idx ON public.pds_records USING btree (did, "repoRev");

CREATE INDEX pds_repos_domain_idx ON public.pds_repos USING btree (domain);

CREATE UNIQUE INDEX pds_repos_handle_live_unique ON public.pds_repos USING btree (handle) WHERE (((status)::text <> 'deleted'::text) AND (handle IS NOT NULL));

CREATE INDEX pds_session_refresh_tokens_session_id_idx ON public.pds_session_refresh_tokens USING btree ("sessionId");

CREATE INDEX pds_sessions_app_password_id_idx ON public.pds_sessions USING btree ("appPasswordId");

CREATE INDEX pds_sessions_did_idx ON public.pds_sessions USING btree (did);

CREATE INDEX pds_space_notify_registrations_space_id_expires_at_idx ON public.pds_space_notify_registrations USING btree ("spaceId", "expiresAt");

CREATE INDEX pds_space_record_blobs_did_blob_cid_idx ON public.pds_space_record_blobs USING btree (did, "blobCid");

CREATE INDEX pds_space_record_oplog_created_at_idx ON public.pds_space_record_oplog USING btree ("createdAt");

CREATE INDEX pds_space_records_did_idx ON public.pds_space_records USING btree (did);

CREATE INDEX pds_space_revoked_credentials_expires_at_idx ON public.pds_space_revoked_credentials USING btree ("expiresAt");

CREATE INDEX pds_space_writers_space_id_space_rev_idx ON public.pds_space_writers USING btree ("spaceId", "spaceRev");

CREATE INDEX pds_spaces_did_space_type_uri_idx ON public.pds_spaces USING btree (did, "spaceType", uri);

CREATE INDEX poll_answers_statusid_actorid_index ON public.poll_answers USING btree ("statusId", "actorId");

CREATE INDEX poll_voters_statusid_index ON public.poll_voters USING btree ("statusId");

CREATE INDEX push_subscriptions_actor_idx ON public.push_subscriptions USING btree ("actorId");

CREATE INDEX queue_jobs_created_at_idx ON public.queue_jobs USING btree (created_at);

CREATE INDEX queue_jobs_name_idx ON public.queue_jobs USING btree (name);

CREATE INDEX queue_jobs_status_next_run_at_idx ON public.queue_jobs USING btree (status, next_run_at);

CREATE UNIQUE INDEX rate_limit_key_unique ON public."rateLimit" USING btree (key);

CREATE INDEX rate_limit_last_request_idx ON public."rateLimit" USING btree ("lastRequest");

CREATE INDEX "recipiences_statusId_type_idx" ON public.recipients USING btree ("statusId", type, "createdAt", "updatedAt");

CREATE INDEX "recipients_actorId_statusId_idx" ON public.recipients USING btree ("actorId", "statusId");

CREATE INDEX recipients_status_type_actor_idx ON public.recipients USING btree ("statusId", type, "actorId");

CREATE INDEX recipients_type_actor_created_status_idx ON public.recipients USING btree (type, "actorId", "createdAt", "statusId");

CREATE INDEX relays_actor_id ON public.relays USING btree ("actorId");

CREATE INDEX relays_state ON public.relays USING btree (state);

CREATE INDEX remote_signature_schemes_expires_at_idx ON public.remote_signature_schemes USING btree ("expiresAt");

CREATE INDEX reports_actor_created ON public.reports USING btree ("actorId", "createdAt");

CREATE INDEX reports_target ON public.reports USING btree ("targetActorId");

CREATE INDEX scheduled_statuses_actorid_index ON public.scheduled_statuses USING btree ("actorId");

CREATE INDEX scheduled_statuses_scheduledat_index ON public.scheduled_statuses USING btree ("scheduledAt");

CREATE INDEX search_documents_actor ON public.search_documents USING btree ("actorId");

CREATE INDEX search_documents_document_text_fts ON public.search_documents USING gin (to_tsvector('simple'::regconfig, "documentText"));

CREATE INDEX search_documents_entity_created ON public.search_documents USING btree ("entityCreatedAt");

CREATE INDEX search_documents_entity_type_entity_id ON public.search_documents USING btree ("entityType", "entityId");

CREATE INDEX search_documents_last_post ON public.search_documents USING btree ("lastPostAt");

CREATE INDEX search_documents_post_count ON public.search_documents USING btree ("postCount");

CREATE INDEX server_filter_keywords_filter_id ON public.server_filter_keywords USING btree ("filterId");

CREATE INDEX server_filters_created ON public.server_filters USING btree ("createdAt");

CREATE INDEX server_filters_expires_at ON public.server_filters USING btree ("expiresAt");

CREATE INDEX "sessions_accountId_token_idx" ON public.sessions USING btree ("accountId", token);

CREATE INDEX sessions_token_idx ON public.sessions USING btree (token);

CREATE INDEX "status_history_statusId_idx" ON public.status_history USING btree ("statusId", "createdAt", "updatedAt");

CREATE INDEX status_link_previews_urlhash_idx ON public.status_link_previews USING btree ("urlHash");

CREATE INDEX status_mutes_status ON public.status_mutes USING btree ("statusId");

CREATE INDEX status_pins_actor_created_status ON public.status_pins USING btree ("actorId", "createdAt", "statusId");

CREATE INDEX status_pins_status ON public.status_pins USING btree ("statusId");

CREATE INDEX status_quotes_authorization_idx ON public.status_quotes USING btree ("authorizationUri");

CREATE INDEX status_quotes_quoted_state_idx ON public.status_quotes USING btree ("quotedStatusId", state, "createdAt");

CREATE INDEX status_reactions_actor ON public.status_reactions USING btree ("actorId");

CREATE INDEX status_reactions_status_created ON public.status_reactions USING btree ("statusId", "createdAt");

CREATE INDEX "statusesReplyHashIndex" ON public.statuses USING btree ("replyHash");

CREATE INDEX "statusesReplyIndex" ON public.statuses USING btree (reply);

CREATE INDEX "statusesUrlHashIndex" ON public.statuses USING btree ("urlHash");

CREATE INDEX "statuses_actorId_idx" ON public.statuses USING btree ("actorId", "createdAt", "updatedAt");

CREATE INDEX statuses_announce_original_actor_idx ON public.statuses USING btree (type, "originalStatusId", "actorId");

CREATE INDEX statuses_reply_created_idx ON public.statuses USING btree (reply, "createdAt", id);

CREATE INDEX statuses_reply_type_idx ON public.statuses USING btree (reply, type);

CREATE UNIQUE INDEX strava_archive_imports_actor_active_idx ON public.strava_archive_imports USING btree ("actorId") WHERE ("resolvedAt" IS NULL);

CREATE INDEX strava_archive_imports_actor_status_idx ON public.strava_archive_imports USING btree ("actorId", status);

CREATE INDEX strava_archive_imports_batch_id_idx ON public.strava_archive_imports USING btree ("batchId");

CREATE INDEX "tags_nameNormalized_type_idx" ON public.tags USING btree ("nameNormalized", type);

CREATE INDEX "tags_statusId_type_idx" ON public.tags USING btree ("statusId", type, "createdAt", "updatedAt");

CREATE INDEX "timelinesActorIdTimelineCreatedAtIndex" ON public.timelines USING btree ("actorId", timeline, "createdAt");

CREATE INDEX "timelinesActorTimelineStatusActorIndex" ON public.timelines USING btree ("actorId", timeline, "statusActorId");

CREATE INDEX "timelinesStatusIdIndex" ON public.timelines USING btree ("statusId");

CREATE INDEX translation_cache_created ON public.translation_cache USING btree ("createdAt");

CREATE INDEX "verificationCodeIndex" ON public.accounts USING btree ("verificationCode");

CREATE INDEX verification_identifier_index ON public.verification USING btree (identifier);

CREATE INDEX wahoo_history_actor_status_idx ON public.wahoo_history_imports USING btree ("actorId", status);

CREATE INDEX wahoo_imports_actor_status_idx ON public.wahoo_imports USING btree ("actorId", status);

CREATE INDEX wahoo_imports_history_idx ON public.wahoo_imports USING btree ("historyImportId");

ALTER TABLE ONLY public.account_archives
    ADD CONSTRAINT "account_archives_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES public.accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.account_import_items
    ADD CONSTRAINT "account_import_items_importId_fkey" FOREIGN KEY ("importId") REFERENCES public.account_imports(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.account_imports
    ADD CONSTRAINT "account_imports_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES public.accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.actors
    ADD CONSTRAINT actors_accountid_foreign FOREIGN KEY ("accountId") REFERENCES public.accounts(id);

ALTER TABLE ONLY public.billing_subscriptions
    ADD CONSTRAINT "billing_subscriptions_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES public.accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bookmark_folders
    ADD CONSTRAINT "bookmark_folders_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.federated_timeline
    ADD CONSTRAINT federated_timeline_statusid_foreign FOREIGN KEY ("statusId") REFERENCES public.statuses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_best_efforts
    ADD CONSTRAINT "fitness_best_efforts_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_best_efforts
    ADD CONSTRAINT "fitness_best_efforts_fitnessFileId_fkey" FOREIGN KEY ("fitnessFileId") REFERENCES public.fitness_files(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_loads
    ADD CONSTRAINT "fitness_file_loads_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_loads
    ADD CONSTRAINT "fitness_file_loads_fitnessFileId_fkey" FOREIGN KEY ("fitnessFileId") REFERENCES public.fitness_files(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_route_data
    ADD CONSTRAINT "fitness_file_route_data_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_route_data
    ADD CONSTRAINT "fitness_file_route_data_fitnessFileId_fkey" FOREIGN KEY ("fitnessFileId") REFERENCES public.fitness_files(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_routes
    ADD CONSTRAINT fitness_file_routes_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_file_routes
    ADD CONSTRAINT fitness_file_routes_fitnessfileid_foreign FOREIGN KEY ("fitnessFileId") REFERENCES public.fitness_files(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_files
    ADD CONSTRAINT fitness_files_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_files
    ADD CONSTRAINT fitness_files_statusid_foreign FOREIGN KEY ("statusId") REFERENCES public.statuses(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.fitness_gear_component_periods
    ADD CONSTRAINT fitness_gear_component_periods_componentid_foreign FOREIGN KEY ("componentId") REFERENCES public.fitness_gear_components(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_gear_components
    ADD CONSTRAINT fitness_gear_components_gearid_foreign FOREIGN KEY ("gearId") REFERENCES public.fitness_gears(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_gears
    ADD CONSTRAINT fitness_gears_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_planned_routes
    ADD CONSTRAINT "fitness_planned_routes_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_route_heatmap_pyramids
    ADD CONSTRAINT fitness_route_heatmap_pyramids_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_route_heatmap_region_names
    ADD CONSTRAINT fitness_route_heatmap_region_names_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_route_heatmap_tiles
    ADD CONSTRAINT fitness_route_heatmap_tiles_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.fitness_route_heatmaps
    ADD CONSTRAINT fitness_route_heatmaps_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id);

ALTER TABLE ONLY public.fitness_settings
    ADD CONSTRAINT fitness_settings_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id);

ALTER TABLE ONLY public.fitness_threshold_history
    ADD CONSTRAINT "fitness_threshold_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.gallery_album_items
    ADD CONSTRAINT gallery_album_items_albumid_foreign FOREIGN KEY ("albumId") REFERENCES public.gallery_albums(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.gallery_album_items
    ADD CONSTRAINT gallery_album_items_mediaid_foreign FOREIGN KEY ("mediaId") REFERENCES public.medias(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.gallery_albums
    ADD CONSTRAINT gallery_albums_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.gallery_gears
    ADD CONSTRAINT gallery_gears_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.gallery_settings
    ADD CONSTRAINT gallery_settings_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.held_posts
    ADD CONSTRAINT "held_posts_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.media_checks
    ADD CONSTRAINT "media_checks_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES public.medias(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.media_edit_files
    ADD CONSTRAINT media_edit_files_mediaid_foreign FOREIGN KEY ("mediaId") REFERENCES public.medias(id) ON DELETE CASCADE;

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT oauthaccesstoken_clientid_foreign FOREIGN KEY ("clientId") REFERENCES public."oauthClient"("clientId");

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT oauthaccesstoken_refreshid_foreign FOREIGN KEY ("refreshId") REFERENCES public."oauthRefreshToken"(id);

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT oauthaccesstoken_sessionid_foreign FOREIGN KEY ("sessionId") REFERENCES public.sessions(id);

ALTER TABLE ONLY public."oauthAccessToken"
    ADD CONSTRAINT oauthaccesstoken_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id);

ALTER TABLE ONLY public."oauthClient"
    ADD CONSTRAINT oauthclient_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id);

ALTER TABLE ONLY public."oauthClientResource"
    ADD CONSTRAINT oauthclientresource_clientid_foreign FOREIGN KEY ("clientId") REFERENCES public."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY public."oauthClientResource"
    ADD CONSTRAINT oauthclientresource_resourceid_foreign FOREIGN KEY ("resourceId") REFERENCES public."oauthResource"(identifier) ON DELETE CASCADE;

ALTER TABLE ONLY public."oauthConsent"
    ADD CONSTRAINT oauthconsent_clientid_foreign FOREIGN KEY ("clientId") REFERENCES public."oauthClient"("clientId");

ALTER TABLE ONLY public."oauthConsent"
    ADD CONSTRAINT oauthconsent_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id);

ALTER TABLE ONLY public."oauthRefreshToken"
    ADD CONSTRAINT oauthrefreshtoken_clientid_foreign FOREIGN KEY ("clientId") REFERENCES public."oauthClient"("clientId");

ALTER TABLE ONLY public."oauthRefreshToken"
    ADD CONSTRAINT oauthrefreshtoken_sessionid_foreign FOREIGN KEY ("sessionId") REFERENCES public.sessions(id);

ALTER TABLE ONLY public."oauthRefreshToken"
    ADD CONSTRAINT oauthrefreshtoken_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id);

ALTER TABLE ONLY public.passkey
    ADD CONSTRAINT passkey_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pds_oauth_authorized_clients
    ADD CONSTRAINT pds_oauth_authorized_clients_did_fkey FOREIGN KEY (did) REFERENCES public.pds_repos(did) ON DELETE CASCADE;

ALTER TABLE ONLY public.pds_oauth_sessions
    ADD CONSTRAINT pds_oauth_sessions_did_fkey FOREIGN KEY (did) REFERENCES public.pds_repos(did) ON DELETE CASCADE;

ALTER TABLE ONLY public.pds_session_refresh_tokens
    ADD CONSTRAINT "pds_session_refresh_tokens_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public.pds_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.status_pins
    ADD CONSTRAINT status_pins_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.status_pins
    ADD CONSTRAINT status_pins_statusid_foreign FOREIGN KEY ("statusId") REFERENCES public.statuses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public."twoFactor"
    ADD CONSTRAINT twofactor_userid_foreign FOREIGN KEY ("userId") REFERENCES public.accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wahoo_history_imports
    ADD CONSTRAINT wahoo_history_imports_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wahoo_imports
    ADD CONSTRAINT wahoo_imports_actorid_foreign FOREIGN KEY ("actorId") REFERENCES public.actors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wahoo_imports
    ADD CONSTRAINT wahoo_imports_fitnessfileid_foreign FOREIGN KEY ("fitnessFileId") REFERENCES public.fitness_files(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.wahoo_imports
    ADD CONSTRAINT wahoo_imports_statusid_foreign FOREIGN KEY ("statusId") REFERENCES public.statuses(id) ON DELETE SET NULL;

