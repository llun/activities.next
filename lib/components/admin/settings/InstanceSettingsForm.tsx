'use client'

import { FC, useState } from 'react'

import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { formRowLabelId } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import { Input } from '@/lib/components/ui/input'
import { Switch } from '@/lib/components/ui/switch'
import { Textarea } from '@/lib/components/ui/textarea'
import type { ResolvedServerSettings } from '@/lib/config/serverSettings'
import {
  MAX_SHORT_NAME_LENGTH,
  getDomainShortName
} from '@/lib/services/domains/domainDisplayName'
import {
  NAV_FEATURE_KEYS,
  type NavFeatureKey
} from '@/lib/services/navigation/navPreferences'
import { AI_CRAWLERS } from '@/lib/services/robots/aiCrawlers'

import { EnvLockLabel } from './EnvLockBadge'
import { LanguagesPicker } from './LanguagesPicker'
import { LinesTextarea } from './LinesTextarea'
import { PolicyDate } from './PolicyDate'
import { ControlRow, SettingsField } from './SettingsField'
import { useServerSettingsForm } from './useServerSettingsForm'

export type ServerSettingLocks = Record<
  string,
  { locked: boolean; envVar?: string }
>

interface InstanceSettingsFormProps {
  settings: ResolvedServerSettings
  locks: ServerSettingLocks
  // When each field's stored value last changed (epoch ms; null from the env
  // or the default), keyed like the settings. Only the policies show it.
  updatedAt?: Record<string, number | null>
}

const DETAILS_KEYS = [
  'instance.name',
  'instance.shortName',
  'instance.description',
  'instance.contactEmail',
  'instance.languages'
]
const POLICY_KEYS = ['policies.termsOfService', 'policies.privacyPolicy']
const REGISTRATION_KEYS = ['registrations.open', 'registrations.allowEmails']
// Optional sections of the product. Off removes the item from everyone's
// navigation; the section itself keeps working for anyone who has a link.
// Keyed by the navigation registry's feature list rather than repeating it, so
// a feature added there is a type error here until it has a switch and the
// sentence that explains what turning it off does.
const FEATURE_COPY: Record<
  NavFeatureKey,
  { label: string; description: string }
> = {
  fitness: {
    label: 'Fitness',
    description:
      'Activity posts, the fitness dashboard, heatmaps, and Strava sync.'
  },
  explore: {
    label: 'Explore',
    description: 'Trends and follow suggestions.'
  },
  messages: {
    label: 'Messages',
    description: 'Direct conversations between accounts.'
  }
}

const FEATURES = NAV_FEATURE_KEYS.map((feature) => ({
  key: `features.${feature}`,
  id: `features-${feature}`,
  ...FEATURE_COPY[feature]
}))

const FEATURE_KEYS = FEATURES.map((feature) => feature.key)

const CRAWLER_KEYS = ['crawlers.allowAi']

// "Markdown. Last updated 12 Oct 2026." under a policy's textarea. The date is
// left out when there is none (a value pinned by the environment, or unset).
const PolicyHelp: FC<{ id: string; updatedAt: number | null }> = ({
  id,
  updatedAt
}) => {
  return (
    <p id={id} className="text-muted-foreground mt-1.5 text-xs">
      Markdown.
      {updatedAt !== null ? (
        <>
          {' '}
          Last updated <PolicyDate at={updatedAt} />.
        </>
      ) : null}
    </p>
  )
}

export const InstanceSettingsForm: FC<InstanceSettingsFormProps> = ({
  settings,
  locks,
  updatedAt: initialUpdatedAt = {}
}) => {
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt)
  const lock = (key: string) => locks[key] ?? { locked: false }
  const { values, setValue, isDirty, statusFor, saveSection } =
    useServerSettingsForm(
      {
        'instance.name': settings.instance.name,
        'instance.shortName': settings.instance.shortName,
        'instance.description': settings.instance.description,
        'instance.contactEmail': settings.instance.contactEmail,
        'instance.languages': settings.instance.languages,
        'policies.termsOfService': settings.policies.termsOfService,
        'policies.privacyPolicy': settings.policies.privacyPolicy,
        'registrations.open': settings.registrations.open,
        'registrations.allowEmails': settings.registrations.allowEmails,
        // Derived like the rows above it: seeded by hand, a feature added later
        // would start as undefined, which leaves its Switch uncontrolled and
        // reading "off" for something that is on.
        ...Object.fromEntries(
          NAV_FEATURE_KEYS.map((feature) => [
            `features.${feature}`,
            settings.features[feature]
          ])
        ),
        'crawlers.allowAi': settings.crawlers.allowAi
      },
      locks
    )
  const detailsStatus = statusFor('details')
  const policiesStatus = statusFor('policies')
  const registrationStatus = statusFor('registrations')
  const featuresStatus = statusFor('features')
  const crawlersStatus = statusFor('crawlers')
  const registrationOpen = values['registrations.open'] as boolean

  const savePolicies = async () => {
    const result = await saveSection('policies', POLICY_KEYS)
    if (result) setUpdatedAt(result.updatedAt)
  }

  const policyFields = [
    {
      key: 'policies.termsOfService',
      id: 'policies-terms',
      label: 'Terms of service'
    },
    {
      key: 'policies.privacyPolicy',
      id: 'policies-privacy',
      label: 'Privacy policy'
    }
  ]

  const pinnedPolicyVars = policyFields.flatMap(({ key }) => {
    const { locked, envVar } = lock(key)
    return locked && envVar ? [envVar] : []
  })

  return (
    <div className="space-y-6">
      <PageHeader
        title="Server settings"
        description="Who this server is and who may join. Values pinned by an environment variable are locked until the variable is removed."
      />

      <Section
        title="Server details"
        description="Public information shown on the about page and in the API."
      >
        <Frame
          form
          footer={
            <SaveBar
              dirty={isDirty(DETAILS_KEYS)}
              saving={detailsStatus.saving}
              saved={detailsStatus.saved}
              error={detailsStatus.error}
              onSave={() => saveSection('details', DETAILS_KEYS)}
            />
          }
        >
          <SettingsField
            label="Server name"
            htmlFor="instance-name"
            locked={lock('instance.name').locked}
            envVar={lock('instance.name').envVar}
          >
            <Input
              id="instance-name"
              value={values['instance.name'] as string}
              disabled={lock('instance.name').locked}
              onChange={(event) =>
                setValue('instance.name', event.target.value)
              }
            />
          </SettingsField>

          <SettingsField
            label="Short name"
            htmlFor="instance-short-name"
            help={`The label under the app's icon on a home screen, up to ${MAX_SHORT_NAME_LENGTH} characters. Leave empty to shorten the server name.`}
          >
            <Input
              id="instance-short-name"
              maxLength={MAX_SHORT_NAME_LENGTH}
              // What an empty field gives, following the name being typed.
              placeholder={getDomainShortName({
                name: values['instance.name'] as string,
                shortName: '',
                domain: ''
              })}
              value={values['instance.shortName'] as string}
              onChange={(event) =>
                setValue('instance.shortName', event.target.value)
              }
            />
          </SettingsField>

          <SettingsField
            label="Short description"
            htmlFor="instance-description"
            help="Shown in the server picker and previews."
            locked={lock('instance.description').locked}
            envVar={lock('instance.description').envVar}
          >
            <Textarea
              id="instance-description"
              rows={3}
              value={values['instance.description'] as string}
              disabled={lock('instance.description').locked}
              onChange={(event) =>
                setValue('instance.description', event.target.value)
              }
            />
          </SettingsField>

          <SettingsField
            label="Contact email"
            htmlFor="instance-contact"
            help="Shared with apps as the admin contact."
            locked={lock('instance.contactEmail').locked}
            envVar={lock('instance.contactEmail').envVar}
          >
            <Input
              id="instance-contact"
              type="email"
              value={values['instance.contactEmail'] as string}
              disabled={lock('instance.contactEmail').locked}
              onChange={(event) =>
                setValue('instance.contactEmail', event.target.value)
              }
            />
          </SettingsField>

          {/* `htmlFor` here is the row's id base (it derives the label and hint
              ids the group is wired to), not a `<label for>` target: the group
              is not a labelable element and is named through
              `aria-labelledby`. */}
          <SettingsField
            label="Languages"
            htmlFor="instance-languages"
            help="Primary languages of this server, advertised for search and trends. The first one is the default."
            locked={lock('instance.languages').locked}
            envVar={lock('instance.languages').envVar}
          >
            <LanguagesPicker
              id="instance-languages"
              aria-labelledby={formRowLabelId('instance-languages')}
              value={values['instance.languages'] as string[]}
              disabled={lock('instance.languages').locked}
              onChange={(next) => setValue('instance.languages', next)}
            />
          </SettingsField>
        </Frame>
      </Section>

      <Section
        title="Terms and privacy"
        description="Used by every domain that doesn't set its own."
      >
        {pinnedPolicyVars.length > 0 ? (
          <Alert
            tone="warning"
            live={false}
            title={`Set by ${pinnedPolicyVars.join(' and ')}.`}
          >
            {pinnedPolicyVars.length > 1
              ? 'Remove the variables to edit them here.'
              : 'Remove the variable to edit it here.'}
          </Alert>
        ) : null}
        <Frame
          form
          footer={
            <SaveBar
              actionLabel="Save terms and privacy"
              idleNote="Changes apply to every domain that uses the server terms."
              dirty={isDirty(POLICY_KEYS)}
              saving={policiesStatus.saving}
              saved={policiesStatus.saved}
              error={policiesStatus.error}
              onSave={() => void savePolicies()}
            />
          }
        >
          {policyFields.map((field) => {
            const { locked, envVar } = lock(field.key)
            const helpId = `${field.id}-help`
            return (
              <SettingsField
                key={field.key}
                className="sm:items-start"
                label={
                  locked ? (
                    <EnvLockLabel envVar={envVar}>{field.label}</EnvLockLabel>
                  ) : (
                    field.label
                  )
                }
                htmlFor={field.id}
              >
                <div>
                  <Textarea
                    id={field.id}
                    rows={16}
                    className="font-mono"
                    aria-describedby={locked ? undefined : helpId}
                    value={values[field.key] as string}
                    disabled={locked}
                    onChange={(event) =>
                      setValue(field.key, event.target.value)
                    }
                  />
                  {locked ? null : (
                    <PolicyHelp
                      id={helpId}
                      updatedAt={updatedAt[field.key] ?? null}
                    />
                  )}
                </div>
              </SettingsField>
            )
          })}
        </Frame>
      </Section>

      <Section
        title="Registrations"
        description="Control who can create an account on this server."
      >
        <Frame
          form
          footer={
            <SaveBar
              dirty={isDirty(REGISTRATION_KEYS)}
              saving={registrationStatus.saving}
              saved={registrationStatus.saved}
              error={registrationStatus.error}
              onSave={() => saveSection('registrations', REGISTRATION_KEYS)}
            />
          }
        >
          <ControlRow
            label={
              registrationOpen
                ? 'Registrations are open'
                : 'Registrations are closed'
            }
            description={
              registrationOpen
                ? 'Anyone with an allowed email can sign up.'
                : 'New sign-ups are rejected; existing accounts are unaffected.'
            }
            htmlFor="registrations-open"
            locked={lock('registrations.open').locked}
            envVar={lock('registrations.open').envVar}
          >
            <Switch
              id="registrations-open"
              checked={registrationOpen}
              disabled={lock('registrations.open').locked}
              onCheckedChange={(checked) =>
                setValue('registrations.open', checked)
              }
            />
          </ControlRow>

          <SettingsField
            label="Allowed email addresses"
            htmlFor="registrations-allow-emails"
            help="One address per line. Leave empty to allow any email."
            locked={lock('registrations.allowEmails').locked}
            envVar={lock('registrations.allowEmails').envVar}
          >
            <LinesTextarea
              id="registrations-allow-emails"
              value={values['registrations.allowEmails'] as string[]}
              disabled={lock('registrations.allowEmails').locked}
              onChange={(next) => setValue('registrations.allowEmails', next)}
            />
          </SettingsField>
        </Frame>
      </Section>

      <Section
        title="Optional features"
        description="Turn a feature off to remove it from navigation for every account on this server."
      >
        <Frame
          form
          footer={
            <SaveBar
              dirty={isDirty(FEATURE_KEYS)}
              saving={featuresStatus.saving}
              saved={featuresStatus.saved}
              error={featuresStatus.error}
              onSave={() => saveSection('features', FEATURE_KEYS)}
            />
          }
        >
          {FEATURES.map((feature) => (
            <ControlRow
              key={feature.key}
              label={feature.label}
              description={feature.description}
              htmlFor={feature.id}
              locked={lock(feature.key).locked}
              envVar={lock(feature.key).envVar}
            >
              <Switch
                id={feature.id}
                checked={values[feature.key] as boolean}
                disabled={lock(feature.key).locked}
                onCheckedChange={(checked) => setValue(feature.key, checked)}
              />
            </ControlRow>
          ))}
        </Frame>
      </Section>

      <Section
        title="Crawlers and robots.txt"
        description="What robots.txt asks of bots that read this server. Search engines keep their current access."
      >
        <Frame
          form
          footer={
            <SaveBar
              dirty={isDirty(CRAWLER_KEYS)}
              saving={crawlersStatus.saving}
              saved={crawlersStatus.saved}
              error={crawlersStatus.error}
              onSave={() => saveSection('crawlers', CRAWLER_KEYS)}
            />
          }
        >
          <ControlRow
            label="Let AI crawlers read this server"
            description={`Off asks ${AI_CRAWLERS.length} AI-training crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended, Applebot-Extended, Meta-ExternalAgent, Bytespider and others) to stay away from every page.`}
            htmlFor="crawlers-allow-ai"
            locked={lock('crawlers.allowAi').locked}
            envVar={lock('crawlers.allowAi').envVar}
          >
            <Switch
              id="crawlers-allow-ai"
              checked={values['crawlers.allowAi'] as boolean}
              disabled={lock('crawlers.allowAi').locked}
              onCheckedChange={(checked) =>
                setValue('crawlers.allowAi', checked)
              }
            />
          </ControlRow>
        </Frame>
      </Section>
    </div>
  )
}
