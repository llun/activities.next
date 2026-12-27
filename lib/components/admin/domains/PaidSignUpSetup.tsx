import { Check, Circle } from 'lucide-react'
import { FC } from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { PAID_SIGN_UP_ENV } from '@/lib/config/environmentTemplates'
import { PRICES_NEED } from '@/lib/services/billing/priceTerms'
import type {
  PaidSignUpRequirement,
  PaidSignUpSetup
} from '@/lib/services/billing/setup'
import type { AdminDomainDetail } from '@/lib/services/domains/adminDomainTypes'
import { cn } from '@/lib/utils'

// What each part is called and where it is set.
const PARTS: Record<PaidSignUpRequirement, { name: string; where: string }> = {
  'secret-key': {
    name: 'Stripe key',
    where: PAID_SIGN_UP_ENV['secret-key']
  },
  'webhook-secret': {
    name: 'Stripe webhook secret',
    where: PAID_SIGN_UP_ENV['webhook-secret']
  },
  prices: {
    name: 'Monthly and yearly price',
    where: `${PAID_SIGN_UP_ENV.prices}, both active in Stripe${PRICES_NEED}`
  },
  storage: {
    name: 'Storage of the plan',
    where: PAID_SIGN_UP_ENV.storage
  },
  'file-check': {
    name: 'Known illegal file check',
    where: PAID_SIGN_UP_ENV['file-check']
  },
  'text-check': {
    name: 'Text check',
    where: PAID_SIGN_UP_ENV['text-check']
  },
  'image-check': {
    name: 'Image check',
    where: PAID_SIGN_UP_ENV['image-check']
  },
  email: { name: 'Email', where: PAID_SIGN_UP_ENV.email },
  'domain-check': {
    name: 'Domain reaches this server',
    where: 'Check, on this page'
  },
  'terms-of-service': {
    name: 'Its own terms of service',
    where: 'Terms and privacy, on this page'
  },
  'privacy-policy': {
    name: 'Its own privacy policy',
    where: 'Terms and privacy, on this page'
  },
  'contact-email': {
    name: 'Its own contact email',
    where: 'Identity, on this page'
  },
  'contact-profile': {
    name: 'Contact profile',
    where: 'Paid plan, on this page'
  },
  'email-sender': {
    name: 'Sender address',
    where: 'Paid plan, on this page'
  }
}

/** Whether a domain that sells a plan is open, and if not, why. */
export const PaidSignUpAlert: FC<{ domain: AdminDomainDetail }> = ({
  domain: { paidSignUpSetup, status, signupsOpen }
}) => {
  if (!paidSignUpSetup) return null
  const missing = paidSignUpSetup.requirements.filter(({ done }) => !done)
  if (missing.length > 0) {
    return (
      <Alert
        tone="warning"
        live={false}
        title={`Paid sign-ups are closed: ${missing.length === 1 ? '1 thing is' : `${missing.length} things are`} missing`}
      >
        Visitors see nothing about plans or prices until the list under Setup is
        done.
      </Alert>
    )
  }
  if (status === 'on' && signupsOpen) return null
  return (
    <Alert
      tone="info"
      live={false}
      title="Everything for paid sign-ups is set up"
    >
      {status === 'on'
        ? 'Turn on “Sign-ups open” under Registrations to let people join.'
        : 'Turn on the domain, and “Sign-ups open” under Registrations, to let people join.'}
    </Alert>
  )
}

/** Every part a domain needs before it takes paid sign-ups. */
export const PaidSignUpSetupList: FC<{ setup: PaidSignUpSetup }> = ({
  setup: { requirements }
}) => (
  <Section
    headingLevel={3}
    title="Setup"
    meta={`${requirements.filter(({ done }) => done).length} of ${requirements.length} done`}
  >
    <FramedList aria-label="Setup">
      {requirements.map(({ key, done }) => {
        const Icon = done ? Check : Circle
        return (
          <FramedListItem key={key} className="flex items-center gap-3 text-sm">
            <Icon
              aria-hidden="true"
              className={cn(
                'size-4 shrink-0',
                done ? 'text-success-text' : 'text-muted-foreground'
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{PARTS[key].name}</span>
              <span className="text-muted-foreground block text-xs wrap-anywhere">
                {PARTS[key].where}
              </span>
            </span>
            <span className="text-muted-foreground shrink-0 text-xs">
              {done ? 'Done' : 'Missing'}
            </span>
          </FramedListItem>
        )
      })}
    </FramedList>
  </Section>
)
