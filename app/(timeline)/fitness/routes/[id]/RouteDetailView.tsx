'use client'

import { Link2, Pencil, Trash2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { CopyLinkButton } from '@/app/u/heatmaps/[token]/CopyLinkButton'
import {
  shareFitnessPlannedRoute,
  unshareFitnessPlannedRoute
} from '@/lib/client'
import { deleteFitnessPlannedRoute } from '@/lib/client'
import { BackLink } from '@/lib/components/back-link'
import { DownloadRouteGpxButton } from '@/lib/components/fitness/DownloadRouteGpxButton'
import { PlannedRouteOverview } from '@/lib/components/fitness/PlannedRouteOverview'
import { PageHeader } from '@/lib/components/page-header'
import { ConfirmDialog } from '@/lib/components/photo-editor/ConfirmDialog'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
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
import { estimatePlannedRouteSeconds } from '@/lib/fitness/plannedRoute/summary'
import type { PlannedRouteSport } from '@/lib/fitness/plannedRoute/types'
import { formatRelativeTime } from '@/lib/fitness/relativeTime'
import { getSportLabel } from '@/lib/services/fitness-files/sportTypes'
import type { PlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

interface Props {
  route: PlannedRouteEntity
  mapProvider: PublicMapProvider
  /** The owner's own four-week average speeds, for the estimate. */
  speeds: Partial<Record<PlannedRouteSport, number>>
  /** The server's clock, so "Edited 2d ago" matches between SSR and hydration. */
  currentTime: number
  /** The route starts or ends inside one of the owner's privacy locations. */
  touchesPrivacyLocation: boolean
  /** The origin share links are built on (the actor's own domain). */
  shareOrigin: string
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

export const RouteDetailView: FC<Props> = ({
  route,
  mapProvider,
  speeds,
  currentTime,
  touchesPrivacyLocation,
  shareOrigin
}) => {
  const router = useRouter()
  const [shareToken, setShareToken] = useState(route.shareToken)
  const [isShareBusy, setIsShareBusy] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const [isShareConfirmOpen, setIsShareConfirmOpen] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const shareUrl = shareToken
    ? `${shareOrigin.replace(/\/+$/, '')}/u/routes/${shareToken}`
    : null

  const share = async () => {
    setIsShareConfirmOpen(false)
    setIsShareBusy(true)
    setShareError(null)
    try {
      setShareToken(await shareFitnessPlannedRoute(route.id))
    } catch (error) {
      setShareError(errorMessage(error, 'Failed to share the route.'))
    } finally {
      setIsShareBusy(false)
    }
  }

  const stopSharing = async () => {
    setIsShareBusy(true)
    setShareError(null)
    try {
      await unshareFitnessPlannedRoute(route.id)
      setShareToken(null)
    } catch (error) {
      setShareError(errorMessage(error, 'Failed to stop sharing the route.'))
    } finally {
      setIsShareBusy(false)
    }
  }

  const handleCreateShareLink = () => {
    if (touchesPrivacyLocation) setIsShareConfirmOpen(true)
    else void share()
  }

  const handleDeleteDialogOpenChange = (open: boolean) => {
    if (isDeleting) return
    setIsDeleteDialogOpen(open)
    if (!open) setDeleteError(null)
  }

  const handleDelete = async () => {
    setIsDeleting(true)
    setDeleteError(null)
    try {
      await deleteFitnessPlannedRoute(route.id)
      router.push('/fitness/routes')
      router.refresh()
    } catch (error) {
      setDeleteError(errorMessage(error, 'Failed to delete the route.'))
      setIsDeleting(false)
    }
  }

  return (
    <div className="space-y-6">
      <BackLink href="/fitness/routes" accessibleName="Back to routes" />

      <PageHeader
        title={route.name}
        description={`${getSportLabel(route.sport)} · Edited ${formatRelativeTime(currentTime - route.updatedAt)}`}
        // Three actions beside the title would squeeze it on a phone.
        stackActionsOnMobile
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link
                href={`/fitness/routes/${encodeURIComponent(route.id)}/edit`}
              >
                <Pencil />
                Edit
              </Link>
            </Button>
            <DownloadRouteGpxButton
              name={route.name}
              description={route.description}
              sport={route.sport}
              doc={route.route}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isDeleting}
              onClick={() => {
                setDeleteError(null)
                setIsDeleteDialogOpen(true)
              }}
            >
              <Trash2 />
              Delete
            </Button>
          </>
        }
      />

      <PlannedRouteOverview
        name={route.name}
        doc={route.route}
        mapProvider={mapProvider}
        distanceMeters={route.distanceMeters}
        elevationGainMeters={route.elevationGainMeters}
        elevationLossMeters={route.elevationLossMeters}
        movingSeconds={estimatePlannedRouteSeconds(
          route.distanceMeters,
          route.sport,
          speeds
        )}
      />

      {route.description && (
        <p className="whitespace-pre-line break-words text-sm leading-relaxed">
          {route.description}
        </p>
      )}

      <Section title="Sharing">
        {shareError && <Alert title={shareError} />}
        {shareUrl ? (
          <>
            {touchesPrivacyLocation && (
              <Alert
                tone="warning"
                live={false}
                title="The link shows the whole line"
              >
                This route starts or ends inside one of your privacy locations,
                and anyone with the link sees that end too.
              </Alert>
            )}
            <Frame className="flex flex-wrap items-center gap-2 p-4">
              <Input
                readOnly
                type="text"
                value={shareUrl}
                aria-label="Share link"
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1"
              />
              <CopyLinkButton url={shareUrl} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isShareBusy}
                onClick={stopSharing}
              >
                Stop sharing
              </Button>
            </Frame>
          </>
        ) : (
          <Frame className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-sm text-muted-foreground">
              Only you can see this route.
            </p>
            <Button
              type="button"
              size="sm"
              disabled={isShareBusy}
              onClick={handleCreateShareLink}
            >
              <Link2 />
              Create share link
            </Button>
          </Frame>
        )}
      </Section>

      <ConfirmDialog
        open={isShareConfirmOpen}
        title="Share the whole route?"
        description="This route starts or ends inside one of your privacy locations. Anyone with the link sees the whole line, including that end."
        cancelLabel="Keep private"
        confirmLabel="Share anyway"
        onCancel={() => setIsShareConfirmOpen(false)}
        onConfirm={share}
      />

      <Dialog
        open={isDeleteDialogOpen}
        onOpenChange={handleDeleteDialogOpenChange}
      >
        <DialogContent showCloseButton={!isDeleting}>
          <DialogHeader>
            <DialogTitle>Delete this route?</DialogTitle>
            <DialogDescription>
              This cannot be undone. A share link to it stops working.
            </DialogDescription>
          </DialogHeader>
          {deleteError && <Alert title={deleteError} />}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => handleDeleteDialogOpenChange(false)}
              disabled={isDeleting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={isDeleting}
            >
              {isDeleting ? 'Deleting…' : 'Delete route'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
