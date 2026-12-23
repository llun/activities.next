'use client'

import { FC, useState } from 'react'

import { updateAdminDomainPaidPlan } from '@/lib/client'
import { SettingsField } from '@/lib/components/admin/settings/SettingsField'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Input } from '@/lib/components/ui/input'
import { Select } from '@/lib/components/ui/select'
import { EXTRA_STORAGE_PRICES_ENV } from '@/lib/config/environmentTemplates'
import { describePlanPrice } from '@/lib/services/billing/planPrice'
import {
  EXTRA_STORAGE_STEP_BYTES,
  type PlanPrices
} from '@/lib/services/billing/plans'
import {
  ADMIN_DOMAIN_FIELD_LIMITS,
  type AdminDomainDetail
} from '@/lib/services/domains/adminDomainTypes'
import {
  DEFAULT_DAILY_SIGN_UPS,
  MAX_DAILY_SIGN_UPS
} from '@/lib/services/domains/signUpLimit'
import { formatFileSize } from '@/lib/utils/formatFileSize'

interface Props {
  domain: AdminDomainDetail
  prices: PlanPrices | null
  /** One step of extra storage; null while none is sold. */
  storagePrices: PlanPrices | null
  onSaved: (domain: AdminDomainDetail) => void
}

const pickValues = (domain: AdminDomainDetail) => ({
  // Only the shared plan is sold on a domain of this server.
  isPaid: domain.signupPlan !== null,
  dailyLimit: String(domain.signupDailyLimit ?? DEFAULT_DAILY_SIGN_UPS),
  contactProfile: domain.contactProfile ?? '',
  senderAddress: domain.emailFromAddress ?? ''
})
type Values = ReturnType<typeof pickValues>

/**
 * The domain page's Paid plan box: whether people who sign up here pay, how
 * many can join in a day, and the domain's own contact and sender address,
 * which paid sign-ups need. What is still missing is in the list below it.
 */
export const DomainPaidPlanBox: FC<Props> = ({
  domain,
  prices,
  storagePrices,
  onSaved
}) => {
  const [values, setValues] = useState(() => pickValues(domain))
  const [baseline, setBaseline] = useState(values)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = domain.domain

  const { isPaid } = values
  const dailyLimit = Number(values.dailyLimit)
  const isDailyLimitValid =
    Number.isInteger(dailyLimit) &&
    dailyLimit >= 1 &&
    dailyLimit <= MAX_DAILY_SIGN_UPS
  const dirty = (Object.keys(values) as (keyof Values)[]).some(
    (key) => values[key] !== baseline[key]
  )

  const update = (patch: Partial<Values>) => {
    setSaved(false)
    setValues((current) => ({ ...current, ...patch }))
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const next = await updateAdminDomainPaidPlan(name, {
        signupPlan: isPaid ? 'shared' : null,
        // The rest is out of sight while sign-ups are free, so it stays as it is.
        ...(isPaid
          ? {
              signupDailyLimit:
                dailyLimit === DEFAULT_DAILY_SIGN_UPS ? null : dailyLimit,
              contactProfile: values.contactProfile.trim() || null,
              emailFromAddress: values.senderAddress.trim() || null
            }
          : null)
      })
      setValues(pickValues(next))
      setBaseline(pickValues(next))
      setSaved(true)
      onSaved(next)
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Failed to save changes.'
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Frame
      form
      footer={
        <SaveBar
          idleNote={
            <>
              Changes apply to <span className="wrap-anywhere">{name}</span>{' '}
              only.
            </>
          }
          dirty={dirty}
          saving={saving}
          saved={saved}
          error={error}
          disabledReason={
            isPaid && !isDailyLimitValid
              ? `New members a day must be from 1 to ${MAX_DAILY_SIGN_UPS}`
              : undefined
          }
          onSave={() => void save()}
        />
      }
    >
      <SettingsField
        label="Plan"
        htmlFor="domain-plan"
        help={
          <>
            {prices
              ? `What people pay for when they sign up here. Prices come from Stripe: ${describePlanPrice(prices.month, 'month')}, ${describePlanPrice(prices.year, 'year')}.`
              : 'What people pay for when they sign up here. Prices come from Stripe.'}
            {isPaid ? (
              <span className="mt-1 block wrap-anywhere">
                {storagePrices
                  ? `Members can add storage, for every ${formatFileSize(EXTRA_STORAGE_STEP_BYTES)}: ${describePlanPrice(storagePrices.month, 'month')}, ${describePlanPrice(storagePrices.year, 'year')}.`
                  : `Members cannot buy more storage until ${EXTRA_STORAGE_PRICES_ENV} are set, both active in Stripe.`}
              </span>
            ) : null}
          </>
        }
      >
        <Select
          id="domain-plan"
          value={isPaid ? 'shared' : ''}
          onChange={(event) => update({ isPaid: event.target.value !== '' })}
        >
          <option value="">None, sign-ups are free</option>
          <option value="shared">Shared domain</option>
        </Select>
      </SettingsField>
      {isPaid ? (
        <>
          <SettingsField
            label="New members a day"
            htmlFor="domain-daily-limit"
            help="Sign-ups close until the next day once this many joined."
          >
            <Input
              id="domain-daily-limit"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_DAILY_SIGN_UPS}
              value={values.dailyLimit}
              onChange={(event) => update({ dailyLimit: event.target.value })}
            />
          </SettingsField>
          <SettingsField
            label="Contact profile"
            htmlFor="domain-contact-profile"
            help={
              <>
                A profile on <span className="wrap-anywhere">{name}</span> that
                members and other servers can write to.
              </>
            }
          >
            <Input
              id="domain-contact-profile"
              value={values.contactProfile}
              placeholder={`username@${name}`}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                update({ contactProfile: event.target.value })
              }
            />
          </SettingsField>
          <SettingsField
            label="Sender address"
            htmlFor="domain-sender-address"
            help={
              <>
                Mail to members of <span className="wrap-anywhere">{name}</span>{' '}
                comes from this address. Your mail service has to allow it.
              </>
            }
          >
            <Input
              id="domain-sender-address"
              type="email"
              value={values.senderAddress}
              maxLength={ADMIN_DOMAIN_FIELD_LIMITS.emailFromAddress}
              placeholder={`noreply@${name}`}
              autoComplete="off"
              onChange={(event) =>
                update({ senderAddress: event.target.value })
              }
            />
          </SettingsField>
        </>
      ) : null}
    </Frame>
  )
}
