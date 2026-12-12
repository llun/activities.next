'use client'

import { Check, ChevronDown, Clock, Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { cancelActorDeletion, setDefaultActor, switchActor } from '@/lib/client'
import { setActiveOfflineSession } from '@/lib/client/offline/offlineDb'
import { ActorInfo, AddActorDialog } from '@/lib/components/actor-switcher'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'

interface ActorsSectionProps {
  currentActor: ActorInfo
  actors: ActorInfo[]
  currentDefault: string | null
}

export function ActorsSection({
  currentActor,
  actors,
  currentDefault
}: ActorsSectionProps) {
  const router = useRouter()
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  const [selectedActorId, setSelectedActorId] = useState<string>(
    () =>
      actors.find((actor) => actor.id === currentActor.id)?.id ??
      actors[0]?.id ??
      currentActor.id
  )
  const [isSwitching, setIsSwitching] = useState(false)
  const [isSavingDefault, setIsSavingDefault] = useState(false)
  const isCancellingRef = useRef(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [message, setMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)

  useEffect(() => {
    isCancellingRef.current = false
    setIsCancelling(false)
  }, [actors])

  const selectedActor =
    actors.find((actor) => actor.id === selectedActorId) || actors[0]

  const getAvatarInitial = (username: string) => {
    if (!username) return '?'
    return username[0].toUpperCase()
  }

  const getHandle = (actor: ActorInfo) => `@${actor.username}@${actor.domain}`

  const handleSwitchActor = async () => {
    if (selectedActorId === currentActor.id || isSwitching) return

    // Check if actor is pending deletion
    const actor = actors.find((a) => a.id === selectedActorId)
    if (actor?.deletionStatus) return

    setIsSwitching(true)
    setMessage(null)
    try {
      const didSwitch = await switchActor({ actorId: selectedActorId })

      if (didSwitch) {
        try {
          await setActiveOfflineSession({ actorId: selectedActorId })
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
      setIsSwitching(false)
    }
  }

  const handleSaveDefault = async () => {
    if (!selectedActorId) return

    setIsSavingDefault(true)
    setMessage(null)

    try {
      await setDefaultActor({ actorId: selectedActorId })
      setMessage({ type: 'success', text: 'Default profile updated' })
      router.refresh()
    } catch {
      setMessage({ type: 'error', text: 'Failed to update default profile' })
    } finally {
      setIsSavingDefault(false)
    }
  }

  const handleCancelDeletion = async (
    actorId: string,
    e?: React.MouseEvent | React.SyntheticEvent
  ) => {
    e?.stopPropagation()
    if (isCancellingRef.current || isCancelling) return

    isCancellingRef.current = true
    setIsCancelling(true)
    setMessage(null)
    try {
      await cancelActorDeletion({ actorId })
      router.refresh()
    } catch (err) {
      isCancellingRef.current = false
      setIsCancelling(false)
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

  const hasChanges = selectedActorId !== currentDefault
  const canSwitch =
    selectedActorId !== currentActor.id &&
    !actors.find((a) => a.id === selectedActorId)?.deletionStatus
  const hasMultipleActors = actors.length > 1

  return (
    <>
      {message && (
        <Alert
          tone={message.type === 'success' ? 'success' : 'error'}
          title={message.text}
        />
      )}

      <Frame
        form
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              onClick={handleSwitchActor}
              disabled={
                isSwitching ||
                !canSwitch ||
                isSavingDefault ||
                !hasMultipleActors ||
                isCancelling
              }
              className="w-full sm:w-auto"
            >
              {isSwitching ? 'Switching…' : 'Switch to profile'}
            </Button>
            <Button
              type="button"
              onClick={handleSaveDefault}
              disabled={
                isSavingDefault ||
                !hasChanges ||
                isSwitching ||
                !hasMultipleActors ||
                isCancelling
              }
              variant="outline"
              className="w-full sm:w-auto"
            >
              {isSavingDefault ? 'Saving…' : 'Set as default'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsDialogOpen(true)}
              disabled={isSwitching || isSavingDefault || isCancelling}
              className="w-full sm:w-auto"
            >
              <Plus className="h-4 w-4 mr-2" />
              Add profile
            </Button>
          </div>
        }
      >
        <FormRow
          label="Profile"
          htmlFor="actorSectionTrigger"
          hint="Pick a profile to switch to, or the one you sign in as by default."
        >
          {({ describedBy, labelledBy }) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  id="actorSectionTrigger"
                  // The row's label and the actor shown, so the button reads
                  // "Actor Alice @alice@…" rather than only the actor.
                  aria-labelledby={`${labelledBy} actorSectionTriggerValue`}
                  aria-describedby={describedBy}
                  className="border-input bg-background hover:bg-muted flex h-(--control-h) w-full cursor-pointer items-center gap-2 rounded-md border px-3 py-1 text-left text-base shadow-[inset_0_1px_0_hsl(0_0%_0%/0.04)] transition-[color,box-shadow] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm outline-none focus-visible:outline-none focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText]"
                  disabled={isSwitching || isSavingDefault || isCancelling}
                >
                  <Avatar className="size-6">
                    {selectedActor?.iconUrl && (
                      <AvatarImage src={selectedActor.iconUrl} />
                    )}
                    <AvatarFallback className="bg-(--skeleton) text-xs font-semibold text-muted-foreground dark:bg-input-surface">
                      {getAvatarInitial(selectedActor?.username || '')}
                    </AvatarFallback>
                  </Avatar>
                  <span
                    id="actorSectionTriggerValue"
                    className="flex min-w-0 flex-1 items-baseline gap-1.5"
                  >
                    <span className="min-w-0 truncate">
                      <ActorDisplayName
                        name={selectedActor?.name || selectedActor?.username}
                        tags={selectedActor?.tags}
                      />
                    </span>
                    <span className="text-muted-foreground min-w-0 shrink-[999] truncate text-xs">
                      {selectedActor ? getHandle(selectedActor) : ''}
                    </span>
                    {selectedActorId === currentActor.id && (
                      <span className="text-xs text-muted-foreground shrink-0">
                        (current)
                      </span>
                    )}
                  </span>
                  <ChevronDown className="size-3.5 text-muted-foreground shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-[var(--radix-dropdown-menu-trigger-width)]"
              >
                {actors.map((actor) => {
                  const isPendingDeletion = actor.deletionStatus === 'scheduled'
                  const isDeleting = actor.deletionStatus === 'deleting'
                  const reducedOpacity = isPendingDeletion || isDeleting
                  const isCurrent = actor.id === currentActor.id
                  const isDisabled =
                    isSwitching || isSavingDefault || isDeleting || isCancelling

                  return (
                    <DropdownMenuItem
                      key={actor.id}
                      onSelect={() => {
                        if (isPendingDeletion) {
                          handleCancelDeletion(actor.id)
                        } else if (!isDeleting) {
                          setSelectedActorId(actor.id)
                        }
                      }}
                      // Keep the row clickable for cancellation when deletion is scheduled.
                      disabled={isDisabled}
                      className="flex items-center gap-3"
                    >
                      <Avatar
                        className={`h-8 w-8 ${reducedOpacity ? 'opacity-60' : ''}`}
                      >
                        {actor.iconUrl && <AvatarImage src={actor.iconUrl} />}
                        <AvatarFallback className="bg-(--skeleton) text-xs font-semibold text-muted-foreground dark:bg-input-surface">
                          {getAvatarInitial(actor.username)}
                        </AvatarFallback>
                      </Avatar>
                      <div
                        className={`flex-1 overflow-hidden ${reducedOpacity ? 'opacity-60' : ''}`}
                      >
                        <p className="text-sm font-medium truncate">
                          <ActorDisplayName
                            name={actor.name || actor.username}
                            tags={actor.tags}
                          />
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {isPendingDeletion ? (
                            <span className="text-warning-text flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              Pending deletion
                            </span>
                          ) : isDeleting ? (
                            <span className="text-destructive-text">
                              Deleting…
                            </span>
                          ) : (
                            getHandle(actor)
                          )}
                        </p>
                      </div>
                      {isCurrent && !isPendingDeletion && !isDeleting && (
                        <span className="text-xs text-muted-foreground shrink-0">
                          (current)
                        </span>
                      )}
                      {actor.id === selectedActorId && (
                        <Check className="h-4 w-4 text-primary" />
                      )}
                      {isPendingDeletion && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            handleCancelDeletion(actor.id, e)
                          }}
                          disabled={isCancelling}
                        >
                          Cancel
                        </Button>
                      )}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </FormRow>
      </Frame>

      <AddActorDialog
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        domain={currentActor.domain}
        onSuccess={handleActorCreated}
      />
    </>
  )
}
