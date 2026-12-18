import { type Kysely, SqliteAdapter, sql } from 'kysely'

// Drops what retired features left behind, none of which the app reads or
// writes any more:
//
// - `collections`, `collection_members` and `collection_timeline`: the
//   retired collections feature, with `reports.collectionIds` and the
//   `added_to_collection` / `collection_update` notification rows it wrote;
// - `clients`, `tokens` and `auth_codes`: the Mastodon API OAuth tables the
//   better-auth OAuth provider (`oauthClient`, `oauthAccessToken`, ...)
//   replaced;
// - `legacy_fitness_heatmap_media_cleanup`: the bookkeeping of a one-off
//   heatmap media cleanup.
//
// No foreign key, trigger or view refers to any of these tables or to the
// column, so the order does not matter and SQLite's `drop column` needs no
// table rebuild. Safe to run twice: every step is guarded.
//
// `down` re-creates the tables and the column EMPTY, with the definitions the
// schema dumps had (on both backends `reports.collectionIds` comes back as
// the last column); the dropped rows are gone, so restore a backup to get
// them back.

const RETIRED_TABLES = [
  'collection_timeline',
  'collection_members',
  'collections',
  'auth_codes',
  'tokens',
  'clients',
  'legacy_fitness_heatmap_media_cleanup'
] as const

const RETIRED_NOTIFICATION_TYPES = ['added_to_collection', 'collection_update']

// oxlint-disable-next-line typescript/no-explicit-any
const isSqlite = (db: Kysely<any>) =>
  db.getExecutor().adapter instanceof SqliteAdapter

// oxlint-disable-next-line typescript/no-explicit-any
const hasReportsCollectionIds = async (db: Kysely<any>) => {
  const tables = await db.introspection.getTables()
  const reports = tables.find((table) => table.name === 'reports')
  return Boolean(
    reports?.columns.some((column) => column.name === 'collectionIds')
  )
}

// oxlint-disable-next-line typescript/no-explicit-any
export const up = async (db: Kysely<any>): Promise<void> => {
  await db
    .deleteFrom('notifications')
    .where('type', 'in', RETIRED_NOTIFICATION_TYPES)
    .execute()

  for (const table of RETIRED_TABLES) {
    await db.schema.dropTable(table).ifExists().execute()
  }

  if (await hasReportsCollectionIds(db)) {
    await db.schema.alterTable('reports').dropColumn('collectionIds').execute()
  }
}

// The definitions in migrations/schema.sqlite.sql before this migration.
const SQLITE_DOWN = [
  'CREATE TABLE IF NOT EXISTS "clients" (`id` varchar(255), "name" varchar(255), `secret` varchar(255), `redirectUris` text, `scopes` text, `website` varchar(255), `createdAt` datetime default CURRENT_TIMESTAMP, `updatedAt` datetime default CURRENT_TIMESTAMP, primary key (`id`))',
  'CREATE UNIQUE INDEX IF NOT EXISTS `applications_clientname_unique` on "clients" ("name")',
  'CREATE TABLE IF NOT EXISTS `tokens` (`accessToken` varchar(255), `refreshToken` varchar(255) null, `accessTokenExpiresAt` datetime, `refreshTokenExpiresAt` datetime null, `clientId` varchar(255), `actorId` varchar(255), `accountId` varchar(255), `scopes` json, `createdAt` datetime default CURRENT_TIMESTAMP, `updatedAt` datetime default CURRENT_TIMESTAMP, primary key (`accessToken`))',
  'CREATE TABLE IF NOT EXISTS `auth_codes` (`code` varchar(255), `redirectUri` varchar(255) null, `codeChallenge` varchar(255) null, `codeChallengeMethod` varchar(255) null, `clientId` varchar(255), `actorId` varchar(255), `accountId` varchar(255), `scopes` json, `expiresAt` datetime, `createdAt` datetime default CURRENT_TIMESTAMP, `updatedAt` datetime default CURRENT_TIMESTAMP, primary key (`code`))',
  'CREATE TABLE IF NOT EXISTS `legacy_fitness_heatmap_media_cleanup` (`actorId` varchar(255) not null, `imagePath` varchar(255) not null, `createdAt` datetime not null, `deletedAt` datetime, `error` text, primary key (`actorId`, `imagePath`))',
  "CREATE TABLE IF NOT EXISTS `collections` (`seq` integer not null primary key autoincrement, `id` varchar(255) not null, `ownerActorId` varchar(255) not null, `title` varchar(255) not null, `description` text, `topic` varchar(255), `language` varchar(10), `visibility` varchar(16) not null default 'public', `publicFeed` boolean not null default '1', `createdAt` datetime default CURRENT_TIMESTAMP, `updatedAt` datetime default CURRENT_TIMESTAMP, `sensitive` boolean not null default '0')",
  'CREATE UNIQUE INDEX IF NOT EXISTS `collections_id_unique` on `collections` (`id`)',
  'CREATE INDEX IF NOT EXISTS `collections_owner_created` on `collections` (`ownerActorId`, `createdAt`)',
  "CREATE TABLE IF NOT EXISTS `collection_members` (`seq` integer not null primary key autoincrement, `id` varchar(255) not null, `collectionSeq` bigint not null, `targetActorId` varchar(255) not null, `featureState` varchar(16) not null default 'pending', `createdAt` datetime default CURRENT_TIMESTAMP)",
  'CREATE UNIQUE INDEX IF NOT EXISTS `collection_members_id_unique` on `collection_members` (`id`)',
  'CREATE UNIQUE INDEX IF NOT EXISTS `collection_members_collection_target_unique` on `collection_members` (`collectionSeq`, `targetActorId`)',
  'CREATE INDEX IF NOT EXISTS `collection_members_target` on `collection_members` (`targetActorId`)',
  'CREATE TABLE IF NOT EXISTS `collection_timeline` (`id` integer not null primary key autoincrement, `collectionSeq` bigint not null, `memberSeq` bigint not null, `statusId` varchar(255) not null, `sortKey` bigint not null)',
  'CREATE UNIQUE INDEX IF NOT EXISTS `collection_timeline_collection_status_unique` on `collection_timeline` (`collectionSeq`, `statusId`)',
  'CREATE INDEX IF NOT EXISTS `collection_timeline_read` on `collection_timeline` (`collectionSeq`, `sortKey`)',
  'CREATE INDEX IF NOT EXISTS `collection_timeline_member` on `collection_timeline` (`memberSeq`)',
  'CREATE INDEX IF NOT EXISTS `collection_timeline_status` on `collection_timeline` (`statusId`)'
]

// The definitions in migrations/schema.sql before this migration: `bigserial`
// is the `bigint` column with its owned `<table>_<column>_seq` sequence.
const POSTGRES_DOWN = [
  `CREATE TABLE IF NOT EXISTS clients (
    id character varying(255) NOT NULL,
    name character varying(255),
    secret character varying(255),
    "redirectUris" text,
    scopes text,
    website character varying(255),
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT applications_pkey PRIMARY KEY (id),
    CONSTRAINT applications_clientname_unique UNIQUE (name)
  )`,
  `CREATE TABLE IF NOT EXISTS tokens (
    "accessToken" character varying(255) NOT NULL,
    "refreshToken" character varying(255),
    "accessTokenExpiresAt" timestamp with time zone,
    "refreshTokenExpiresAt" timestamp with time zone,
    "clientId" character varying(255),
    "actorId" character varying(255),
    "accountId" character varying(255),
    scopes jsonb,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tokens_pkey PRIMARY KEY ("accessToken")
  )`,
  `CREATE TABLE IF NOT EXISTS auth_codes (
    code character varying(255) NOT NULL,
    "redirectUri" character varying(255),
    "codeChallenge" character varying(255),
    "codeChallengeMethod" character varying(255),
    "clientId" character varying(255),
    "actorId" character varying(255),
    "accountId" character varying(255),
    scopes jsonb,
    "expiresAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT auth_codes_pkey PRIMARY KEY (code)
  )`,
  `CREATE TABLE IF NOT EXISTS legacy_fitness_heatmap_media_cleanup (
    "actorId" character varying(255) NOT NULL,
    "imagePath" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "deletedAt" timestamp with time zone,
    error text,
    CONSTRAINT legacy_fitness_heatmap_media_cleanup_pkey PRIMARY KEY ("actorId", "imagePath")
  )`,
  `CREATE TABLE IF NOT EXISTS collections (
    seq bigserial NOT NULL,
    id character varying(255) NOT NULL,
    "ownerActorId" character varying(255) NOT NULL,
    title character varying(255) NOT NULL,
    description text,
    topic character varying(255),
    language character varying(10),
    visibility character varying(16) DEFAULT 'public'::character varying NOT NULL,
    "publicFeed" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    sensitive boolean DEFAULT false NOT NULL,
    CONSTRAINT collections_pkey PRIMARY KEY (seq),
    CONSTRAINT collections_id_unique UNIQUE (id)
  )`,
  'CREATE INDEX IF NOT EXISTS collections_owner_created ON collections USING btree ("ownerActorId", "createdAt")',
  `CREATE TABLE IF NOT EXISTS collection_members (
    seq bigserial NOT NULL,
    id character varying(255) NOT NULL,
    "collectionSeq" bigint NOT NULL,
    "targetActorId" character varying(255) NOT NULL,
    "featureState" character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT collection_members_pkey PRIMARY KEY (seq),
    CONSTRAINT collection_members_id_unique UNIQUE (id),
    CONSTRAINT collection_members_collection_target_unique UNIQUE ("collectionSeq", "targetActorId")
  )`,
  'CREATE INDEX IF NOT EXISTS collection_members_target ON collection_members USING btree ("targetActorId")',
  `CREATE TABLE IF NOT EXISTS collection_timeline (
    id bigserial NOT NULL,
    "collectionSeq" bigint NOT NULL,
    "memberSeq" bigint NOT NULL,
    "statusId" character varying(255) NOT NULL,
    "sortKey" bigint NOT NULL,
    CONSTRAINT collection_timeline_pkey PRIMARY KEY (id),
    CONSTRAINT collection_timeline_collection_status_unique UNIQUE ("collectionSeq", "statusId")
  )`,
  'CREATE INDEX IF NOT EXISTS collection_timeline_member ON collection_timeline USING btree ("memberSeq")',
  'CREATE INDEX IF NOT EXISTS collection_timeline_read ON collection_timeline USING btree ("collectionSeq", "sortKey")',
  'CREATE INDEX IF NOT EXISTS collection_timeline_status ON collection_timeline USING btree ("statusId")'
]

// oxlint-disable-next-line typescript/no-explicit-any
export const down = async (db: Kysely<any>): Promise<void> => {
  for (const statement of isSqlite(db) ? SQLITE_DOWN : POSTGRES_DOWN) {
    await sql.raw(statement).execute(db)
  }

  if (!(await hasReportsCollectionIds(db))) {
    await db.schema
      .alterTable('reports')
      .addColumn('collectionIds', 'text', (col) =>
        col.notNull().defaultTo('[]')
      )
      .execute()
  }
}
