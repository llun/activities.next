// Descriptors for the admin "Configure environment" builder on Posts & media.
//
// Some infrastructure is deliberately environment-only — it is read once at
// boot and never from the database (media storage, the fitness map provider).
// The builder assembles a copy-pasteable `.env` block from these descriptors so
// an admin does not have to hunt through the docs for variable names; it never
// reads or writes a value itself.
//
// The variable *names* live in lib/config because environment variable name
// constants must stay inside it (see AGENTS.md, enforced by envAccess.test.ts).
// This module deliberately reads nothing from process.env, so the admin Client
// Component can import it.

export interface EnvTemplateField {
  // Environment variable this input fills in.
  name: string
  label: string
  // Example shown *in the input*. Never emitted into the generated block: an
  // example that reached a `.env` verbatim would be a working configuration
  // built out of values the operator does not own (see EnvBlockBuilder).
  placeholder: string
  // A genuinely correct value the operator can keep, emitted into the block
  // when nothing is typed. Only where the example is itself a correct value —
  // an illustrative one is not. This is a default of the field, not of the
  // variable: the resolvers have no app-level defaults, and omitting a required
  // variable entirely fails config validation.
  defaultValue?: string
  // Left out of the generated block until the admin types a value. Required
  // fields always appear, carrying their `defaultValue` if they have one and
  // otherwise empty, as a visible to-do.
  optional?: boolean
  // Masked in the preview, included verbatim when copied.
  secret?: boolean
}

export interface EnvTemplateChoice {
  // Value written to the area's selector variable.
  value: string
  label: string
  fields: EnvTemplateField[]
  // Extra sentence appended to the selector help for this choice.
  note?: string
}

export interface EnvTemplateArea {
  value: string
  // Label in the "Environment area" dropdown.
  label: string
  // Sentence fragment used in the "the server reads … from the environment"
  // notice.
  subject: string
  // Help line under the "Environment area" dropdown.
  blurb: string
  // The variable the choice selector writes, and its label.
  selectorLabel: string
  selectorName: string
  choices: EnvTemplateChoice[]
  defaultChoice: string
}

// The whole media-storage family is environment-only, so the read-only backend
// field on Posts & media names the family rather than one variable.
export const MEDIA_STORAGE_ENV_PREFIX = 'ACTIVITIES_MEDIA_STORAGE_*'

/**
 * Which variables a part of paid sign-ups comes from, for the setup list of a
 * domain in Admin. The other parts are set in Admin itself.
 */
export const PAID_SIGN_UP_ENV = {
  'secret-key': 'ACTIVITIES_BILLING_STRIPE_SECRET_KEY',
  'webhook-secret': 'ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET',
  prices:
    'ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH and ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_YEAR',
  storage: 'ACTIVITIES_BILLING_SHARED_STORAGE_BYTES',
  'file-check': 'ACTIVITIES_CONTENT_CHECK_HASH_*',
  'text-check': 'ACTIVITIES_CONTENT_CHECK_TEXT_*',
  'image-check': 'ACTIVITIES_CONTENT_CHECK_IMAGE_*',
  email: 'ACTIVITIES_EMAIL_*'
}

/** Not in that list: a plan can be sold without extra storage. */
export const EXTRA_STORAGE_ENV =
  'ACTIVITIES_BILLING_EXTRA_STORAGE_STEP_BYTES, ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH and ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_YEAR'

const MEDIA_STORAGE_FILESYSTEM_FIELDS: EnvTemplateField[] = [
  {
    name: 'ACTIVITIES_MEDIA_STORAGE_PATH',
    label: 'Media directory',
    placeholder: './uploads',
    // The one placeholder that is also a correct value, so it is also the one
    // that belongs in the block untyped: `ACTIVITIES_MEDIA_STORAGE_PATH=` is
    // rejected by both storage resolvers, which would leave the filesystem
    // block — the block an operator can otherwise paste and run — inert.
    defaultValue: './uploads'
  }
]

const MEDIA_STORAGE_S3_FIELDS: EnvTemplateField[] = [
  {
    name: 'ACTIVITIES_MEDIA_STORAGE_BUCKET',
    label: 'Bucket',
    placeholder: 'media.example.social'
  },
  {
    name: 'ACTIVITIES_MEDIA_STORAGE_REGION',
    label: 'Region',
    placeholder: 'eu-central-1'
  },
  {
    name: 'ACTIVITIES_MEDIA_STORAGE_ENDPOINT',
    label: 'Endpoint — optional, for R2 / MinIO',
    // A non-AWS example on purpose: leaving this unset is what selects AWS, so
    // an AWS URL here would illustrate the one value nobody should set.
    placeholder: 'https://<account>.r2.cloudflarestorage.com',
    optional: true
  },
  {
    name: 'ACTIVITIES_MEDIA_STORAGE_HOSTNAME',
    label: 'Public hostname or CDN — optional',
    placeholder: 'media.example.social',
    optional: true
  },
  // Credentials are not ACTIVITIES_* variables: the AWS SDK resolves them from
  // its standard chain, so these are the plain AWS names.
  {
    name: 'AWS_ACCESS_KEY_ID',
    label: 'Access key ID',
    placeholder: 'AKIA0000EXAMPLE',
    optional: true
  },
  {
    name: 'AWS_SECRET_ACCESS_KEY',
    label: 'Secret access key',
    placeholder: 'your-secret-access-key',
    secret: true,
    optional: true
  }
]

const FITNESS_APPLE_MAPS_FIELDS: EnvTemplateField[] = [
  {
    name: 'ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID',
    label: 'Team ID',
    placeholder: '4B93FXY2A9'
  },
  {
    name: 'ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID',
    label: 'Key ID',
    placeholder: '7G8HQZ2XKD'
  },
  {
    name: 'ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY',
    label: 'Private key (.p8), PEM',
    // The resolver expands a single-line, \n-escaped PEM back into a real key,
    // which is the only form that survives a one-line .env value.
    placeholder: '-----BEGIN PRIVATE KEY-----\\nMIGTAgEAMBMGByqGSM49…',
    secret: true
  }
]

export const ENV_TEMPLATE_AREAS: EnvTemplateArea[] = [
  {
    value: 'storage',
    label: 'Media storage — filesystem or S3',
    subject: 'storage',
    blurb: 'Where uploaded media lives.',
    selectorLabel: 'Storage type',
    selectorName: 'ACTIVITIES_MEDIA_STORAGE_TYPE',
    defaultChoice: 's3',
    choices: [
      {
        value: 'fs',
        label: 'Local filesystem — simplest, single server',
        fields: MEDIA_STORAGE_FILESYSTEM_FIELDS
      },
      {
        value: 's3',
        label: 'S3-compatible — AWS S3, Cloudflare R2, MinIO',
        fields: MEDIA_STORAGE_S3_FIELDS,
        note: 'Credentials come from the standard AWS chain — leave the key fields empty when the host already supplies an IAM role.'
      }
    ]
  },
  {
    value: 'maps',
    label: 'Fitness maps — route maps & heatmaps',
    subject: 'fitness maps',
    blurb: 'Powers activity route maps and heatmaps.',
    selectorLabel: 'Map provider',
    selectorName: 'ACTIVITIES_FITNESS_MAP_PROVIDER',
    defaultChoice: 'osm',
    choices: [
      {
        value: 'osm',
        label: 'OpenStreetMap — no key needed',
        fields: [],
        note: 'OpenStreetMap needs no credentials — this one line is the whole block.'
      },
      {
        value: 'apple',
        label: 'Apple Maps',
        fields: FITNESS_APPLE_MAPS_FIELDS,
        note: 'All three values are required; with any of them missing the provider falls back to OpenStreetMap.'
      }
    ]
  }
]
