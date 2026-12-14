'use client'

import { FC, useId, useRef, useState } from 'react'

import { updateAccountBirthDate, updateAccountName } from '@/lib/client'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Input } from '@/lib/components/ui/input'

interface Props {
  currentName: string
  /** `YYYY-MM-DD`, or `''` when the account has none. */
  currentBirthDate: string
}

/**
 * The account's name and birthdate: one form, one box, one Save (see
 * **Forms** under Surfaces in docs/architecture.md). Each field is sent to its
 * own route, and only when it changed.
 */
export const AccountDetailsForm: FC<Props> = ({
  currentName,
  currentBirthDate
}) => {
  const [name, setName] = useState(currentName)
  const [birthDate, setBirthDate] = useState(currentBirthDate)
  // What the account holds now, so Save knows when there is nothing to save.
  const [savedName, setSavedName] = useState(currentName)
  const [savedBirthDate, setSavedBirthDate] = useState(currentBirthDate)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [birthDateError, setBirthDateError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // A half-typed date reads as '', which the route takes as "clear". Read
  // badInput at submit: clearing the rest of a half-typed date fires no change.
  const birthDateRef = useRef<HTMLInputElement>(null)
  const birthDateErrorId = useId()

  const dirty = name !== savedName || birthDate !== savedBirthDate

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaved(false)
    setError('')
    if (birthDateRef.current?.validity.badInput) {
      setBirthDateError('Enter a full date, or clear the field to remove it.')
      birthDateRef.current.focus()
      return
    }
    setBirthDateError('')
    setIsLoading(true)

    try {
      if (name !== savedName) {
        await updateAccountName({ name })
        setSavedName(name)
      }
      if (birthDate !== savedBirthDate) {
        await updateAccountBirthDate({ birthDate })
        setSavedBirthDate(birthDate)
      }
      setSaved(true)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'An error occurred. Please try again.'
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    // method="post" is a real protection here, not just defense-in-depth: the
    // inputs are NAMED, so on a native (pre-hydration/no-JS) submit they are
    // successful controls and a method-less <form> — which defaults to GET —
    // would serialize them into the URL. POST keeps them in the request body.
    <form onSubmit={handleSubmit} method="post">
      <Frame
        form
        footer={
          <SaveBar
            submit
            dirty={dirty}
            saving={isLoading}
            saved={saved}
            error={error}
          />
        }
      >
        <FormRow
          label="Account name"
          htmlFor="inputName"
          hint="Used in admin and account lists."
        >
          {({ describedBy }) => (
            <Input
              name="name"
              type="text"
              id="inputName"
              aria-describedby={describedBy}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setSaved(false)
              }}
              placeholder="Your full name"
              maxLength={255}
            />
          )}
        </FormRow>
        <FormRow
          label="Birthdate"
          htmlFor="inputBirthDate"
          hint="Private. Used where an age is needed, for example Bluesky apps' age check."
        >
          {({ describedBy }) => (
            <div className="space-y-1">
              <Input
                name="birthDate"
                type="date"
                id="inputBirthDate"
                ref={birthDateRef}
                aria-describedby={
                  birthDateError
                    ? `${birthDateErrorId} ${describedBy ?? ''}`.trim()
                    : describedBy
                }
                aria-invalid={birthDateError ? true : undefined}
                value={birthDate}
                onChange={(e) => {
                  setBirthDate(e.target.value)
                  setBirthDateError('')
                  setSaved(false)
                }}
              />
              {birthDateError && (
                // Announced: Enter in the field leaves focus where it was,
                // so moving focus there says nothing.
                <p
                  id={birthDateErrorId}
                  role="alert"
                  className="text-xs text-destructive-text"
                >
                  {birthDateError}
                </p>
              )}
            </div>
          )}
        </FormRow>
      </Frame>
    </form>
  )
}
