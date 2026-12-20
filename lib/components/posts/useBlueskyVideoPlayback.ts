'use client'

import type Hls from 'hls.js'
import { RefObject, useEffect, useState } from 'react'

import {
  BLUESKY_VIDEO_MEDIA_TYPE,
  isBlueskyVideoPlaylistUrl
} from '@/lib/types/domain/attachmentHelpers'

// The HLS player for browsers that cannot play the playlist themselves (all
// but Safari and a few others). Loaded only when a video is played, so a feed
// never downloads it just to show a poster.
const loadHls = () => import('hls.js').then((module) => module.default)

const play = (video: HTMLVideoElement) => {
  // A refused play (no user activation left after loading the player) leaves
  // the video paused with its controls showing, so the viewer taps play.
  video.play?.()?.catch?.(() => undefined)
}

/**
 * Plays a Bluesky video's HLS playlist in `videoRef` once `active` is true:
 * natively where the browser says it plays HLS (Safari), and through hls.js
 * otherwise or when that native attempt fails (Chrome answers `maybe` yet
 * refuses Bluesky's MPEG-TS segments). Returns true once playback failed (an
 * address off the Bluesky video host, no HLS support, or a fatal load error),
 * so the caller can offer the post on Bluesky instead.
 */
export const useBlueskyVideoPlayback = (
  videoRef: RefObject<HTMLVideoElement | null>,
  url: string,
  active: boolean
): boolean => {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!active) return
    const video = videoRef.current
    if (!video) return
    let cancelled = false
    let hls: Hls | null = null
    // A failed video is replaced by a link, so its player is torn down now
    // rather than when the poster unmounts.
    const fail = () => {
      if (cancelled) return
      hls?.destroy()
      hls = null
      setFailed(true)
    }

    if (!isBlueskyVideoPlaylistUrl(url)) {
      fail()
      return
    }

    const playWithHls = () => {
      loadHls()
        .then((HlsPlayer) => {
          if (cancelled) return
          if (!HlsPlayer.isSupported()) {
            fail()
            return
          }
          // A strip tile or a phone column needs no full-size rendition.
          const instance = new HlsPlayer({ capLevelToPlayerSize: true })
          hls = instance
          instance.on(HlsPlayer.Events.ERROR, (_event, data) => {
            if (data.fatal) fail()
          })
          instance.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
            if (!cancelled) play(video)
          })
          instance.loadSource(url)
          instance.attachMedia(video)
        })
        .catch(fail)
    }

    // A native player reports a playlist it cannot play as an error event:
    // hls.js gets the next try.
    const onNativeError = () => {
      video.removeEventListener('error', onNativeError)
      if (cancelled) return
      video.removeAttribute('src')
      playWithHls()
    }

    if (video.canPlayType(BLUESKY_VIDEO_MEDIA_TYPE)) {
      video.addEventListener('error', onNativeError)
      video.src = url
      play(video)
    } else {
      playWithHls()
    }

    return () => {
      cancelled = true
      video.removeEventListener('error', onNativeError)
      hls?.destroy()
      video.pause?.()
      video.removeAttribute('src')
    }
  }, [active, url, videoRef])

  return failed
}
