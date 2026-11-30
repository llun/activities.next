'use client'

import { FC, useRef, useState } from 'react'

import { updateAccountBirthDate } from '@/lib/client'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Input } from '@/lib/components/ui/input'

interface Props {
  /** `YYYY-MM-DD`, or `''` when the account has none. */
  currentBirthDate: string
}

export const ChangeBirthDateForm: FC<Props> = ({ currentBirthDate }) => {
  const [birthDate, setBirthDate] = useState(currentBirthDate)
  // What the account holds now, so Save knows when there is nothing to save.
  const [savedBirthDate, setSavedBirthDate] = useState(currentBirthDate)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // A half-typed date reads as '', which the route takes as "clear". Read
  // badInput at submit: clearing the rest of a half-typed date fires no change.
  const inputRef = useRef<HTMLInputElement>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaved(false)
    if (inputRef.current?.validity.badInput) {
      setError('Enter a full date, or clear the field to remove it.')
      return
    }
    setError('')
    setIsLoading(true)

    try {
      await updateAccountBirthDate({ birthDate })

      setSavedBirthDate(birthDate)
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
    // method="post" keeps a native (pre-hydration/no-JS) submit out of the URL,
    // as the name form does.
    <form onSubmit={handleSubmit} method="post">
      <Frame
        form
        footer={
          <SaveBar
            submit
            dirty={birthDate !== savedBirthDate}
            saving={isLoading}
            saved={saved}
            error={error}
          />
        }
      >
        <FormRow
          label="Birthdate"
          htmlFor="inputBirthDate"
          hint="Private. Used where an age is needed, for example Bluesky apps' age check."
        >
          <Input
            name="birthDate"
            type="date"
            id="inputBirthDate"
            ref={inputRef}
            value={birthDate}
            onChange={(e) => {
              setBirthDate(e.target.value)
              setSaved(false)
            }}
          />
        </FormRow>
      </Frame>
    </form>
  )
}
