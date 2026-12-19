/**
 * @vitest-environment jsdom
 */
import { createActivityPhotoPinElement } from './activityPhotoPin'

describe('createActivityPhotoPinElement', () => {
  const pin = {
    attachmentId: 'photo-1',
    latitude: 46.5,
    longitude: 6.6,
    thumbnailUrl: 'https://llun.test/photo-1.jpg',
    label: 'A heron'
  }

  it('draws the thumbnail as a pointer-only shortcut to the photo', () => {
    const onOpen = vi.fn()
    const element = createActivityPhotoPinElement(pin, onOpen)

    // The map is one image to assistive technology: the pin takes no focus
    // and is out of the accessibility tree.
    expect(element.getAttribute('aria-hidden')).toBe('true')
    expect(element.dataset.activityPhotoPin).toBe('photo-1')
    const button = element.querySelector('button')!
    expect(button.tabIndex).toBe(-1)
    expect(button.querySelector('img')?.getAttribute('src')).toBe(
      'https://llun.test/photo-1.jpg'
    )

    button.click()
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})
