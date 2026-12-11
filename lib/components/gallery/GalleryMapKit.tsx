'use client'

import { FC, useEffect, useRef, useState } from 'react'

import {
  APPLE_MAPS_LABEL,
  MAPKIT_LOAD_TIMEOUT_MS,
  type MapKitAnnotation,
  type MapKitCoordinate,
  type MapKitMapSurface,
  type MapKitSurfaceModule,
  boundsToRegion,
  loadMapKitSurface,
  mutedStandardMapType
} from '@/lib/components/fitness/mapkitSurface'
import { useMapKitColorScheme } from '@/lib/components/fitness/useMapKitColorScheme'
import { createGalleryMarkerElement } from '@/lib/components/gallery/galleryMapMarker'
import { getPointBounds } from '@/lib/components/gallery/galleryPlaces'
import { MapLoadingOverlay } from '@/lib/components/map/MapLoadingOverlay'
import type { GalleryMapPoint } from '@/lib/services/gallery/galleryEntities'

/** MapKit clusters annotations that share this identifier. */
export const GALLERY_CLUSTERING_IDENTIFIER = 'gallery-media'
// A single point (or a tight group) still frames with some surrounding context.
const MIN_FRAME_SPAN_DEG = 0.05
const CLUSTER_ZOOM_DIVISOR = 3
// Below this span (about 200 m) a cluster is photos at one spot, as with the
// 0.05 degree snapped `area` points: zooming further reveals nothing, so a tap
// picks the newest photo instead.
const CLUSTER_PICK_SPAN_DEG = 0.002

// What a cluster hands the `annotationForCluster` callback, and the member data
// the annotations carry. MapKit is loaded from a CDN, so this models only the
// members read here.
interface MemberData {
  mediaId: string
  thumbnailUrl: string | null
  // Position in `points`, which the server returns newest first; the lowest is
  // the newest member.
  order: number
  blurred: boolean
}
interface ClusterAnnotation {
  coordinate: MapKitCoordinate
  memberAnnotations: Array<{ data?: MemberData }>
}
type ClusteringMap = MapKitMapSurface & {
  annotationForCluster?: (cluster: ClusterAnnotation) => MapKitAnnotation
}

export interface GalleryMapKitProps {
  points: GalleryMapPoint[]
  /** Whether a point's thumbnail should be blurred (covered media). */
  isPointBlurred?: (point: GalleryMapPoint) => boolean
  /** A single photo's marker was tapped. */
  onPick: (mediaId: string) => void
  /**
   * A cluster that cannot be split further was tapped: every member's id,
   * newest first. Without it the newest member is picked.
   */
  onPickGroup?: (mediaIds: string[]) => void
  /** MapKit can't load or render, so the caller can show its fallback. */
  onUnavailable: () => void
}

/**
 * Apple MapKit JS sibling of the GL gallery map. Each point is a custom
 * thumbnail annotation with a `clusteringIdentifier`, and
 * `annotationForCluster` draws a cluster as the newest member's thumbnail with
 * a count badge, so it matches the MapLibre / Mapbox markers.
 */
export const GalleryMapKit: FC<GalleryMapKitProps> = ({
  points,
  isPointBlurred,
  onPick,
  onPickGroup,
  onUnavailable
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<ClusteringMap | null>(null)
  // Dark with the page; read when the map is created below.
  const colorSchemeRef = useMapKitColorScheme(mapRef)
  const mapkitRef = useRef<MapKitSurfaceModule | null>(null)
  const annotationsRef = useRef<MapKitAnnotation[]>([])
  const [isReady, setIsReady] = useState(false)
  const pointsRef = useRef(points)
  const isPointBlurredRef = useRef(isPointBlurred)
  const onPickRef = useRef(onPick)
  const onPickGroupRef = useRef(onPickGroup)
  const onUnavailableRef = useRef(onUnavailable)
  useEffect(() => {
    pointsRef.current = points
    isPointBlurredRef.current = isPointBlurred
    onPickRef.current = onPick
    onPickGroupRef.current = onPickGroup
    onUnavailableRef.current = onUnavailable
  }, [points, isPointBlurred, onPick, onPickGroup, onUnavailable])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const container = containerRef.current
    if (!container) return

    let cancelled = false
    const loadWatchdog = setTimeout(() => {
      if (!cancelled) onUnavailableRef.current()
    }, MAPKIT_LOAD_TIMEOUT_MS)

    loadMapKitSurface()
      .then((mapkit) => {
        if (cancelled) return
        try {
          const map = new mapkit.Map(container, {
            mapType: mutedStandardMapType(mapkit),
            colorScheme: colorSchemeRef.current,
            showsMapTypeControl: false
          }) as ClusteringMap
          mapRef.current = map
          mapkitRef.current = mapkit

          map.annotationForCluster = (cluster) => {
            const members = cluster.memberAnnotations
            // `memberAnnotations` has no guaranteed order, so the newest member
            // (a thumbnail one if any has it) is picked by position in `points`.
            const byNewest = [...members]
              .filter((member) => member.data)
              .sort((a, b) => a.data!.order - b.data!.order)
            const representative =
              byNewest.find((member) => member.data?.thumbnailUrl) ??
              byNewest[0]
            return new mapkit.Annotation(
              cluster.coordinate,
              () =>
                createGalleryMarkerElement({
                  thumbnailUrl: representative?.data?.thumbnailUrl ?? null,
                  count: members.length,
                  label: `${members.length} photos and videos close together, zoom in`,
                  blurred: Boolean(representative?.data?.blurred),
                  onClick: () => {
                    const { span } = map.region
                    if (
                      span.latitudeDelta < CLUSTER_PICK_SPAN_DEG &&
                      representative?.data
                    ) {
                      if (onPickGroupRef.current) {
                        onPickGroupRef.current(
                          byNewest.flatMap((member) =>
                            member.data ? [member.data.mediaId] : []
                          )
                        )
                      } else {
                        onPickRef.current(representative.data.mediaId)
                      }
                      return
                    }
                    map.setRegionAnimated(
                      new mapkit.CoordinateRegion(
                        new mapkit.Coordinate(
                          cluster.coordinate.latitude,
                          cluster.coordinate.longitude
                        ),
                        new mapkit.CoordinateSpan(
                          span.latitudeDelta / CLUSTER_ZOOM_DIVISOR,
                          span.longitudeDelta / CLUSTER_ZOOM_DIVISOR
                        )
                      ),
                      true
                    )
                  }
                }),
              { animates: false }
            )
          }

          clearTimeout(loadWatchdog)
          setIsReady(true)
        } catch {
          clearTimeout(loadWatchdog)
          if (cancelled) return
          mapRef.current?.destroy()
          mapRef.current = null
          onUnavailableRef.current()
        }
      })
      .catch(() => {
        clearTimeout(loadWatchdog)
        if (!cancelled) onUnavailableRef.current()
      })

    return () => {
      cancelled = true
      clearTimeout(loadWatchdog)
      annotationsRef.current = []
      mapRef.current?.destroy()
      mapRef.current = null
      mapkitRef.current = null
      setIsReady(false)
    }
  }, [])

  // Redraw the annotations and reframe whenever the points change.
  useEffect(() => {
    const map = mapRef.current
    const mapkit = mapkitRef.current
    if (!isReady || !map || !mapkit) return

    for (const annotation of annotationsRef.current) {
      map.removeAnnotation(annotation)
    }
    annotationsRef.current = pointsRef.current.map((point, order) => {
      const blurred = Boolean(isPointBlurredRef.current?.(point))
      const annotation = new mapkit.Annotation(
        new mapkit.Coordinate(point.latitude, point.longitude),
        () =>
          createGalleryMarkerElement({
            thumbnailUrl: point.thumbnailUrl,
            count: 1,
            label: point.subjectName
              ? `${point.subjectName}, open details`
              : 'Photo or video, open details',
            blurred,
            onClick: () => onPickRef.current(point.mediaId)
          }),
        {
          animates: false,
          clusteringIdentifier: GALLERY_CLUSTERING_IDENTIFIER,
          data: {
            mediaId: point.mediaId,
            thumbnailUrl: point.thumbnailUrl,
            order,
            blurred
          } satisfies MemberData
        }
      )
      map.addAnnotation(annotation)
      return annotation
    })

    const bounds = getPointBounds(pointsRef.current)
    if (bounds) {
      const region = boundsToRegion(mapkit, bounds)
      region.span.latitudeDelta = Math.max(
        region.span.latitudeDelta,
        MIN_FRAME_SPAN_DEG
      )
      region.span.longitudeDelta = Math.max(
        region.span.longitudeDelta,
        MIN_FRAME_SPAN_DEG
      )
      map.region = region
    }
  }, [isReady, points, isPointBlurred])

  return (
    <>
      <div ref={containerRef} className="h-full w-full" />
      {!isReady ? (
        <MapLoadingOverlay />
      ) : (
        <span className="bg-background/90 text-muted-foreground pointer-events-none absolute top-2 left-2 rounded-sm px-1.5 py-0.5 text-[10px] font-medium shadow-sm">
          {APPLE_MAPS_LABEL}
        </span>
      )}
    </>
  )
}
