/*
 * Post embeds: replaces each
 *   <blockquote class="activities-embed" data-embed-url="https://<host>/embed/@<user>/<id>">
 * on the page with a sandboxed iframe of that card, and sizes the frame to the
 * height the card reports (app/embed/[actor]/[status]/EmbedHeightReporter.tsx).
 * Only cards on this script's own origin are framed, and a height is only
 * taken from a frame this script made, on that origin. No dependencies; safe
 * to include more than once.
 */
;(function () {
  'use strict'

  var MESSAGE_TYPE = 'activities-embed:height'
  var MAX_HEIGHT = 4000

  var script = document.currentScript
  if (!script || !script.src) return
  var origin
  try {
    origin = new URL(script.src).origin
  } catch {
    return
  }

  var registryKey = '__activitiesEmbeds:' + origin
  var registry = window[registryKey]
  if (!registry) {
    registry = { frames: [] }
    window[registryKey] = registry
    window.addEventListener('message', function (event) {
      if (event.origin !== origin) return
      var data = event.data
      if (!data || data.type !== MESSAGE_TYPE) return
      var height = Number(data.height)
      if (!isFinite(height) || height <= 0) return
      for (var i = 0; i < registry.frames.length; i++) {
        var frame = registry.frames[i]
        if (frame.contentWindow && frame.contentWindow === event.source) {
          frame.height = String(Math.min(Math.ceil(height), MAX_HEIGHT))
          return
        }
      }
    })
  }

  var embed = function () {
    var quotes = document.querySelectorAll(
      'blockquote.activities-embed[data-embed-url]'
    )
    for (var i = 0; i < quotes.length; i++) {
      var quote = quotes[i]
      var url
      try {
        url = new URL(quote.getAttribute('data-embed-url'), document.baseURI)
      } catch {
        continue
      }
      if (url.origin !== origin) continue
      if (url.pathname.indexOf('/embed/') !== 0) continue

      var link = quote.querySelector('a')
      var frame = document.createElement('iframe')
      frame.src = url.href
      frame.className = 'activities-embed'
      frame.title = (link && link.textContent) || 'Post'
      frame.setAttribute(
        'sandbox',
        'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
      )
      frame.setAttribute('loading', 'lazy')
      frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
      frame.width = '560'
      frame.height = '320'
      frame.style.display = 'block'
      frame.style.width = '100%'
      frame.style.maxWidth = '560px'
      frame.style.border = '0'
      frame.style.overflow = 'hidden'
      registry.frames.push(frame)
      quote.parentNode.replaceChild(frame, quote)
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', embed)
  } else {
    embed()
  }
})()
