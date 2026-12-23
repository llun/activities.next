'use client'

import { Clock, Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { cancelActorDeletion, setDefaultActor, switchActor } from '@/lib/client'
import { setActiveOfflineSession } from '@/lib/client/offline/offlineDb'
import { ActorInfo, AddActorDialog } from '@/lib/components/actor-switcher'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { useInstanceLimits } from '@/lib/components/instance-limits'
import { Alert } from '@/lib/components/surface/Alert'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'

interface ActorsSectionProps {
  currentActor: ActorInfo
  actors: ActorInfo[]
  currentDefault: string | null
}

const getAvatarInitial = (username: string) =>
  username ? username[0].toUpperCase() : '?'

const getHandle = (actor: ActorInfo) => `@${actor.username}@${actor.domain}`

/**
 * The account's profiles as one list: each row names the profile, marks the
 * one in use and the default, and offers what can be done with it (switch,
 * make default, cancel a scheduled deletion). An account with one profile gets
 * one read-only row, since there is nothing to pick between.
 */
export function ActorsSection({
  currentActor,
  actors,
  currentDefault
}: ActorsSectionProps) {
  const { maxProfiles } = useInstanceLimits()
  const router = useRouter()
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  // Which row's action is running, so only that button shows its progress.
  const [busy, setBusy] = useState<{
    actorId: string
    action: 'switch' | 'default' | 'cancel'
  } | null>(null)
  const isCancellingRef = useRef(false)
  const [message, setMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)

  useEffect(() => {
    isCancellingRef.current = false
    setBusy((current) => (current?.action === 'cancel' ? null : current))
  }, [actors])

  // "Set as default" and "Cancel deletion" leave their row once the refreshed
  // list arrives, taking focus with them: focus then moves to the row's next
  // action, or its name. It waits for the refreshed data itself, not for the
  // request: Chrome drops focus to body as soon as the buttons go disabled, so
  // the old button would be focused again and then removed.
  const focusRowRef = useRef<{
    actorId: string
    action: 'default' | 'cancel'
  } | null>(null)
  useEffect(() => {
    const pending = focusRowRef.current
    if (!pending || busy) return
    const { actorId, action } = pending
    const refreshed =
      action === 'default'
        ? currentDefault === actorId
        : actors.find((actor) => actor.id === actorId)?.deletionStatus !==
          'scheduled'
    if (!refreshed) return
    focusRowRef.current = null
    const name = document.getElementById(`profile-${actorId}-name`)
    const row = name?.closest('li')
    // Only when focus was lost (or is still in the row), never taking it
    // from somewhere the user moved to meanwhile.
    const active = document.activeElement
    if (active && active !== document.body && !row?.contains(active)) return
    if (!name) return
    const next = row?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    ;(next ?? name).focus()
  }, [actors, currentDefault, busy])

  const single = actors.length <= 1

  const handleSwitchActor = async (actorId: string) => {
    if (actorId === currentActor.id || busy) return
    setBusy({ actorId, action: 'switch' })
    setMessage(null)
    try {
      const didSwitch = await switchActor({ actorId })
      if (didSwitch) {
        try {
          await setActiveOfflineSession({ actorId })
        } catch {
          // safe ignore
        }
        window.location.reload()
      } else {
        setMessage({ type: 'error', text: 'Failed to switch profile' })
      }
    } catch {
      setMessage({ type: 'error', text: 'An error occurred' })
    } finally {
      setBusy(null)
    }
  }

  const handleSaveDefault = async (actorId: string) => {
    if (busy) return
    setBusy({ actorId, action: 'default' })
    setMessage(null)
    try {
      await setDefaultActor({ actorId })
      focusRowRef.current = { actorId, action: 'default' }
      setMessage({ type: 'success', text: 'Default profile updated' })
      router.refresh()
    } catch {
      setMessage({ type: 'error', text: 'Failed to update default profile' })
    } finally {
      setBusy(null)
    }
  }

  const handleCancelDeletion = async (actorId: string) => {
    if (isCancellingRef.current || busy) return
    isCancellingRef.current = true
    setBusy({ actorId, action: 'cancel' })
    setMessage(null)
    try {
      await cancelActorDeletion({ actorId })
      focusRowRef.current = { actorId, action: 'cancel' }
      // Stays busy until the refreshed list arrives (the effect above).
      router.refresh()
    } catch (err) {
      isCancellingRef.current = false
      setBusy(null)
      setMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to cancel profile deletion'
      })
    }
  }

  const handleActorCreated = () => {
    setIsDialogOpen(false)
    window.location.reload()
  }

  return (
    <>
      {message && (
        <Alert
          tone={message.type === 'success' ? 'success' : 'error'}
          title={message.text}
        />
      )}

      <FramedList
        aria-label="Profiles"
        footer={
          maxProfiles !== null && actors.length >= maxProfiles ? null : (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsDialogOpen(true)}
                disabled={busy !== null}
                className="w-full sm:w-auto"
              >
                <Plus aria-hidden="true" />
                Add profile
              </Button>
            </div>
          )
        }
      >
        {actors.map((actor) => {
          const isPendingDeletion = actor.deletionStatus === 'scheduled'
          const isDeleting = actor.deletionStatus === 'deleting'
          const isCurrent = actor.id === currentActor.id
          // One profile is the default whether or not the account says so.
          const isDefault = single || actor.id === currentDefault
          const nameId = `profile-${actor.id}-name`
          const rowBusy = busy?.actorId === actor.id ? busy.action : null

          return (
            <FramedListItem
              key={actor.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2"
            >
              <Avatar
                className={`size-10 ${isPendingDeletion || isDeleting ? 'opacity-60' : ''}`}
              >
                {actor.iconUrl && <AvatarImage src={actor.iconUrl} alt="" />}
                <AvatarFallback className="bg-(--skeleton) text-xs font-semibold text-avatar-initials dark:bg-input-surface">
                  {getAvatarInitial(actor.username)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1 basis-40">
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                  {/* Focusable from script only: where focus lands when
                      the row's action goes away. */}
                  <span
                    id={nameId}
                    tabIndex={-1}
                    className="min-w-0 truncate rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <ActorDisplayName
                      name={actor.name || actor.username}
                      tags={actor.tags}
                    />
                  </span>
                  {isCurrent ? <Badge tone="primary">Current</Badge> : null}
                  {isDefault ? <Badge>Default</Badge> : null}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {isPendingDeletion ? (
                    <span className="text-warning-text inline-flex items-center gap-1">
                      <Clock aria-hidden="true" className="size-3" />
                      Pending deletion
                    </span>
                  ) : isDeleting ? (
                    <span className="text-destructive-text">Deleting…</span>
                  ) : (
                    getHandle(actor)
                  )}
                </p>
              </div>
              {single || isDeleting ? null : (
                <div className="ms-auto flex shrink-0 flex-wrap justify-end gap-2">
                  {isPendingDeletion ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-describedby={nameId}
                      onClick={() => void handleCancelDeletion(actor.id)}
                      disabled={busy !== null}
                    >
                      {rowBusy === 'cancel' ? 'Cancelling…' : 'Cancel deletion'}
                    </Button>
                  ) : (
                    <>
                      {isDefault ? null : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-describedby={nameId}
                          onClick={() => void handleSaveDefault(actor.id)}
                          disabled={busy !== null}
                        >
                          {rowBusy === 'default' ? 'Saving…' : 'Set as default'}
                        </Button>
                      )}
                      {isCurrent ? null : (
                        <Button
                          type="button"
                          size="sm"
                          aria-describedby={nameId}
                          onClick={() => void handleSwitchActor(actor.id)}
                          disabled={busy !== null}
                        >
                          {rowBusy === 'switch' ? 'Switching…' : 'Switch'}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
            </FramedListItem>
          )
        })}
      </FramedList>

      <AddActorDialog
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        domain={currentActor.domain}
        onSuccess={handleActorCreated}
      />
    </>
  )
}
