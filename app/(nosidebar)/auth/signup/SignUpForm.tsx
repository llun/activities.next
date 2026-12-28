'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, FormEvent, ReactNode, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import {
  AuthCardActions,
  AuthCardBody,
  AuthCardFooter
} from '@/app/(nosidebar)/AuthCard'
import { SignUpField, signUp } from '@/lib/client'
import { PlanIncludedList } from '@/lib/components/billing/PlanIncludedList'
import { PlanIntervalField } from '@/lib/components/billing/PlanIntervalField'
import { usePriceTerms } from '@/lib/components/billing/usePriceTerms'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import { Input } from '@/lib/components/ui/input'
import { formatPlanPrice } from '@/lib/services/billing/planPrice'
import type { BillingInterval, PlanPrices } from '@/lib/services/billing/plans'
import { normalizeUsername } from '@/lib/utils/normalizeUsername'
import { signInHref } from '@/lib/utils/signInHref'

import { AgreementLabel } from './AgreementLabel'

interface Props {
  /** The domain the profile is created on: the one this page is visited on. */
  domain: string
  /** What the person is joining, for the agreement line ("Run Club"). */
  displayName: string
  /** Which of the domain's documents the agreement names; none hides it. */
  agreement: { terms: boolean; privacy: boolean } | null
  /**
   * Set where an account has to be paid for, with what it costs if known and
   * what it gives (`getPlanIncluded`).
   */
  payment?: { prices: PlanPrices | null; included?: string[] } | null
  /** The page to come back to with the new account (see `getReturnPath`). */
  returnPath?: string
}

const FIELD_ORDER: SignUpField[] = [
  'username',
  'name',
  'email',
  'password',
  'agreement'
]

const INPUT_IDS: Record<SignUpField, string> = {
  username: 'inputUsername',
  name: 'inputName',
  email: 'inputEmail',
  password: 'inputPassword',
  agreement: 'inputAgreement'
}

const errorId = (field: SignUpField) => `${INPUT_IDS[field]}-error`

// The inline line under one field (docs/architecture.md, Surfaces, Failures).
const FieldError: FC<{ field: SignUpField; message?: string }> = ({
  field,
  message
}) =>
  message ? (
    <p id={errorId(field)} className="text-destructive-text text-xs">
      {message}
    </p>
  ) : null

// `aria-describedby` for a field: its hint (FormRow's id) and, when it has
// one, its error.
const describedBy = (
  hintId: string | undefined,
  field: SignUpField,
  error?: string
): string | undefined =>
  [hintId, error ? errorId(field) : undefined].filter(Boolean).join(' ') ||
  undefined

// The sign-up form. It posts the same fields the no-script form does, to the
// same endpoint, and shows the server's refusals under the fields they belong
// to instead of leaving the browser on a JSON page. Created, it goes where the
// server sent it: the "Check your email" page, or sign-in when this server
// sends no email.
export const SignUpForm: FC<Props> = ({
  domain,
  displayName,
  agreement,
  payment = null,
  returnPath
}) => {
  const router = useRouter()
  const terms = usePriceTerms(payment?.prices ?? null)
  const formRef = useRef<HTMLFormElement>(null)
  const [username, setUsername] = useState('')
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<SignUpField, string>>
  >({})
  const [error, setError] = useState('')
  const [interval, setBillingInterval] = useState<BillingInterval>('year')
  const [isSubmitting, setIsSubmitting] = useState(false)

  // The server lowercases the handle and refuses a leading @, so show it as made.
  const handle = normalizeUsername(username) || 'name'

  const clearFieldError = (field: SignUpField) =>
    setFieldErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isSubmitting) return
    setError('')
    setFieldErrors({})
    setIsSubmitting(true)
    try {
      const result = await signUp(new FormData(event.currentTarget))
      if (result.type === 'created') {
        router.push(result.next)
        return
      }
      // Render the errors (aria-invalid, the error line in aria-describedby)
      // before focus moves, so the first refused field is read with its
      // error rather than before it exists.
      flushSync(() => {
        setFieldErrors(result.fieldErrors)
        setIsSubmitting(false)
      })
      // The page had no terms to agree to, but the server now asks for them
      // (added while the page was open): say so above the form and reload the
      // page's data so the checkbox appears, rather than refuse in silence.
      if (result.fieldErrors.agreement && !agreement) {
        setError(
          'This server now asks you to agree to its terms. Tick the box below, then press Create account again.'
        )
        router.refresh()
        return
      }
      const first = FIELD_ORDER.find((field) => result.fieldErrors[field])
      if (first) {
        formRef.current
          ?.querySelector<HTMLElement>(`#${INPUT_IDS[first]}`)
          ?.focus()
      }
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Couldn't create your account"
      )
      setIsSubmitting(false)
    }
  }

  const textField = (
    field: Exclude<SignUpField, 'agreement'>,
    label: ReactNode,
    hint: ReactNode,
    input: Omit<
      React.ComponentProps<typeof Input>,
      'id' | 'name' | 'aria-invalid' | 'aria-describedby'
    >
  ) => (
    <FormRow
      stacked
      className="p-0"
      label={label}
      htmlFor={INPUT_IDS[field]}
      hint={hint}
    >
      {({ describedBy: hintId }) => (
        <>
          <Input
            {...input}
            id={INPUT_IDS[field]}
            name={field}
            aria-invalid={fieldErrors[field] ? true : undefined}
            aria-describedby={describedBy(hintId, field, fieldErrors[field])}
            onChange={(event) => {
              input.onChange?.(event)
              clearFieldError(field)
            }}
          />
          <FieldError field={field} message={fieldErrors[field]} />
        </>
      )}
    </FormRow>
  )

  return (
    // method/action keep the form working before it hydrates: the browser
    // posts it and the server redirects the same way.
    <form
      ref={formRef}
      method="post"
      action="/api/v1/accounts"
      onSubmit={handleSubmit}
    >
      {returnPath ? (
        <input type="hidden" name="redirectBack" value={returnPath} />
      ) : null}
      <AuthCardBody>
        {error ? <Alert title={error} /> : null}
        {payment ? (
          <>
            <PlanIntervalField
              name="billing_interval"
              value={interval}
              onChange={setBillingInterval}
              terms={terms}
            />
            <PlanIncludedList lines={payment.included ?? []} />
          </>
        ) : null}
        {textField(
          'username',
          'Username',
          <>
            Your profile will be{' '}
            <span className="text-foreground font-medium break-all">
              @{handle}@{domain}
            </span>
          </>,
          {
            type: 'text',
            required: true,
            // Sign-in takes the email, so the email is what a password
            // manager saves as the login name; the handle is not it.
            autoComplete: 'off',
            autoCapitalize: 'none',
            autoCorrect: 'off',
            spellCheck: false,
            value: username,
            onChange: (event) => setUsername(event.target.value)
          }
        )}
        {textField(
          'name',
          <>
            Display name{' '}
            <span className="text-muted-foreground font-normal">
              (optional)
            </span>
          </>,
          'Shown with your posts. You can change it later.',
          { type: 'text', autoComplete: 'name' }
        )}
        {textField('email', 'Email', undefined, {
          type: 'email',
          required: true,
          autoComplete: 'username'
        })}
        {textField('password', 'Password', 'At least 8 characters.', {
          type: 'password',
          required: true,
          minLength: 8,
          autoComplete: 'new-password'
        })}
        {agreement ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-start gap-2.5">
              <Checkbox
                id={INPUT_IDS.agreement}
                name="agreement"
                value="true"
                required
                className="mt-0.5"
                aria-invalid={fieldErrors.agreement ? true : undefined}
                aria-describedby={
                  fieldErrors.agreement ? errorId('agreement') : undefined
                }
                onChange={() => clearFieldError('agreement')}
              />
              <label htmlFor={INPUT_IDS.agreement} className="text-sm">
                <AgreementLabel
                  terms={agreement.terms}
                  privacy={agreement.privacy}
                  name={displayName}
                />
              </label>
            </div>
            <FieldError field="agreement" message={fieldErrors.agreement} />
          </div>
        ) : null}
      </AuthCardBody>

      <AuthCardActions>
        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Creating account…' : 'Create account'}
        </Button>
        {payment ? (
          <p className="text-muted-foreground text-center text-xs">
            You pay
            {terms.prices
              ? ` ${formatPlanPrice(terms.prices[interval])}${terms.suffix}`
              : ''}{' '}
            on the next page, after you confirm your email.
          </p>
        ) : null}
        <AuthCardFooter>
          Already have an account?{' '}
          <Link
            href={signInHref(returnPath)}
            className="text-primary-text hover:underline"
          >
            Sign in
          </Link>
        </AuthCardFooter>
      </AuthCardActions>
    </form>
  )
}
