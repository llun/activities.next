'use client'

import { FC, useEffect } from 'react'

import { STATUS_EMBED_HEIGHT_MESSAGE } from '@/lib/utils/statusEmbed'

interface Props {
  /** The element whose height the frame should take. */
  targetId: string
}

/**
 * Tells the page that framed the card how tall it is, so `public/embed.js`
 * can size the iframe to it: once on load and again whenever the card's box
 * changes (an image arriving, a font, the frame's width). The message carries
 * only the height, so it may go to any parent: embed.js decides whether to
 * believe it by checking the sender.
 */
export const EmbedHeightReporter: FC<Props> = ({ targetId }) => {
  useEffect(() => {
    if (window.parent === window) return
    const element = document.getElementById(targetId)
    if (!element) return

    let lastHeight = -1
    const report = () => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      if (height === lastHeight) return
      lastHeight = height
      window.parent.postMessage(
        { type: STATUS_EMBED_HEIGHT_MESSAGE, height },
        '*'
      )
    }

    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [targetId])

  return null
}
