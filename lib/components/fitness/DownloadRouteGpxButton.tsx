'use client'

import { Download } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'
import {
  buildPlannedRouteGpx,
  getPlannedRouteGpxFileName
} from '@/lib/fitness/plannedRoute/gpx'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

interface Props {
  name: string
  description: string | null
  sport: string
  doc: PlannedRouteDocument
}

/** Saves the route as a GPX file built in the browser; nothing is fetched. */
export const DownloadRouteGpxButton: FC<Props> = ({
  name,
  description,
  sport,
  doc
}) => {
  const handleDownload = () => {
    const blob = new Blob(
      [buildPlannedRouteGpx({ name, description, sport, doc })],
      { type: 'application/gpx+xml' }
    )
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = getPlannedRouteGpxFileName(name)
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={handleDownload}>
      <Download />
      Download GPX
    </Button>
  )
}
