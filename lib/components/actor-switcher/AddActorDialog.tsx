'use client'

import { useEffect, useRef, useState } from 'react'

import { createActor, getActorDomains, switchActor } from '@/lib/client'
import { setActiveOfflineSession } from '@/lib/client/offline/offlineDb'
import {
  confirmDiscardProfileChanges,
  hasUnsavedProfileChanges,
  revokeProfileUnloadAllowance
} from '@/lib/components/settings/profile/unsavedProfileChanges'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Input } from '@/lib/components/ui/input'
import { Label } from '@/lib/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/lib/components/ui/radio-group'

interface AddActorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  domain: string
  onSuccess: () => void
  /** Where focus goes on close; the account menu sends it back to its row. */
  onCloseAutoFocus?: (event: Event) => void
}

export function AddActorDialog({
  open,
  onOpenChange,
  domain,
  onSuccess,
  onCloseAutoFocus
}: AddActorDialogProps) {
  const [username, setUsername] = useState('')
  const [selectedDomain, setSelectedDomain] = useState(domain)
  const [availableDomains, setAvailableDomains] = useState<string[]>([domain])
  const [hostDomain, setHostDomain] = useState(domain)
  const [domainsLoaded, setDomainsLoaded] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)

  const createRequestIdRef = useRef(0)
  const usernameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open || domainsLoaded) {
      return
    }

    const controller = new AbortController()
    let isCancelled = false

    const fetchDomains = async () => {
      try {
        const data = await getActorDomains({ signal: controller.signal })
        if (isCancelled) return

        if (data.domains && Array.isArray(data.domains) && data.host) {
          setAvailableDomains(data.domains)
          setHostDomain(data.host)
          // Set the default domain to host if available
          if (data.domains.includes(data.host)) {
            setSelectedDomain(data.host)
          } else if (data.domains.length > 0) {
            setSelectedDomain(data.domains[0])
          }
        }
        setDomainsLoaded(true)
      } catch (err) {
        if (isCancelled || controller.signal.aborted) {
          return
        }
        setError(err instanceof Error ? err.message : 'Failed to load domains')
      }
    }

    fetchDomains()

    return () => {
      isCancelled = true
      controller.abort()
    }
  }, [open, domainsLoaded])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setFieldError(null)

    if (!username.trim()) {
      setFieldError('Username is required')
      usernameInputRef.current?.focus()
      return
    }

    if (!/^[a-zA-Z0-9_]+$/.test(username)) {
      setFieldError(
        'Username can only contain letters, numbers, and underscores'
      )
      usernameInputRef.current?.focus()
      return
    }

    // The new actor becomes the session's, so ask before it is created.
    if (hasUnsavedProfileChanges() && !(await confirmDiscardProfileChanges())) {
      return
    }

    const currentRequestId = ++createRequestIdRef.current
    setIsLoading(true)
    try {
      const data = await createActor({
        username: username.trim(),
        domain: selectedDomain
      })

      if (currentRequestId !== createRequestIdRef.current) {
        revokeProfileUnloadAllowance()
        return
      }

      // Switch to the new actor
      const didSwitch = await switchActor({
        actorId: data.id
      })

      if (currentRequestId !== createRequestIdRef.current) {
        revokeProfileUnloadAllowance()
        return
      }

      if (!didSwitch) {
        revokeProfileUnloadAllowance()
        setError('Failed to switch profile')
        return
      }

      try {
        await setActiveOfflineSession({ actorId: data.id })
      } catch {
        // safe ignore
      }

      if (currentRequestId !== createRequestIdRef.current) {
        revokeProfileUnloadAllowance()
        return
      }

      setUsername('')
      onSuccess()
    } catch (err) {
      revokeProfileUnloadAllowance()
      if (currentRequestId !== createRequestIdRef.current) {
        return
      }
      setError(
        err instanceof Error
          ? err.message
          : 'An error occurred while creating the profile'
      )
    } finally {
      if (currentRequestId === createRequestIdRef.current) {
        setIsLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!open) {
      createRequestIdRef.current++
      setUsername('')
      setError(null)
      setFieldError(null)
      setIsLoading(false)
    }
  }, [open])

  useEffect(() => {
    return () => {
      createRequestIdRef.current++
    }
  }, [])

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen && isLoading) {
      return
    }
    if (!newOpen) {
      createRequestIdRef.current++
      setUsername('')
      setError(null)
      setFieldError(null)
      setIsLoading(false)
    }
    onOpenChange(newOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={!isLoading}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          if (isLoading) {
            e.preventDefault()
          }
        }}
        onPointerDownOutside={(e) => {
          if (isLoading) {
            e.preventDefault()
          }
        }}
        onInteractOutside={(e) => {
          if (isLoading) {
            e.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Add another profile</DialogTitle>
          <DialogDescription>
            Create a new identity. You can switch between profiles at any time.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {availableDomains.length > 1 && (
            <FormRow stacked className="p-0" label="Domain">
              {({ labelledBy }) => (
                <RadioGroup
                  aria-labelledby={labelledBy}
                  value={selectedDomain}
                  onValueChange={setSelectedDomain}
                  disabled={isLoading}
                >
                  {availableDomains.map((domain) => (
                    <div key={domain} className="flex items-center gap-2">
                      <RadioGroupItem value={domain} id={domain} />
                      <Label htmlFor={domain} className="font-normal">
                        {domain}
                        {domain === hostDomain && (
                          <span className="text-xs text-muted-foreground ml-1">
                            (main)
                          </span>
                        )}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              )}
            </FormRow>
          )}
          <FormRow
            stacked
            className="p-0"
            label="Username"
            htmlFor="username"
            hint={`Your new handle will be @${username || 'username'}@${selectedDomain}`}
          >
            {({ describedBy }) => (
              <>
                <Input
                  id="username"
                  ref={usernameInputRef}
                  placeholder="username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value)
                    setFieldError(null)
                  }}
                  disabled={isLoading}
                  aria-invalid={fieldError ? true : undefined}
                  aria-describedby={
                    [describedBy, fieldError ? 'username-error' : null]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                />
                {fieldError && (
                  <p
                    id="username-error"
                    className="mt-1.5 text-xs text-destructive-text"
                  >
                    {fieldError}
                  </p>
                )}
              </>
            )}
          </FormRow>
          {error && <Alert title={error} />}
          <DialogFooter separated>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={isLoading}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isLoading || !username.trim()}>
              {isLoading ? 'Creating…' : 'Create profile'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
