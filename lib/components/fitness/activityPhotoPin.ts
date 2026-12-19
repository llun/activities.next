import { createGalleryMarkerElement } from '@/lib/components/gallery/galleryMapMarker'

/** A photo pin as the activity map draws it. */
export interface ActivityPhotoPinView {
  attachmentId: string
  latitude: number
  longitude: number
  thumbnailUrl: string | null
  /** The photo's alt text, or a plain description when it has none. */
  label: string
}

/**
 * The gallery map's round thumbnail, drawn on an activity route map by both
 * renderers. The map is one `role="img"` to assistive technology, so the pin
 * is a pointer shortcut only: it takes no focus and is hidden from the
 * accessibility tree. The same photo stays reachable in the post's media.
 */
export const createActivityPhotoPinElement = (
  pin: ActivityPhotoPinView,
  onOpen: () => void
): HTMLElement => {
  const element = createGalleryMarkerElement({
    thumbnailUrl: pin.thumbnailUrl,
    count: 1,
    label: pin.label,
    onClick: onOpen
  })
  element.setAttribute('aria-hidden', 'true')
  element.dataset.activityPhotoPin = pin.attachmentId
  const button = element.querySelector('button')
  if (button) button.tabIndex = -1
  return element
}
