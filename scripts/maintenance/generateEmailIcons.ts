#!/usr/bin/env -S node scripts/run.cjs
// Regenerates the notification type glyphs the emails show in their icon tile
// (`public/email-icons/<type>.png`).
//
// Mail clients don't render SVG, so each glyph is the web's own lucide icon
// (NOTIFICATION_TYPE_CONFIG) drawn as a PNG in its tone's text colour, at three
// times the 15px it is shown at so it stays sharp on high-density screens. The
// output is committed; run this when an icon or a tone colour changes.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import sharp from 'sharp'

import { NOTIFICATION_TYPE_CONFIG } from '@/app/(timeline)/notifications/notificationConfig'
import {
  EMAIL_ICON_TONES,
  EMAIL_ICON_TYPES,
  type EmailIconType,
  getEmailIconPath
} from '@/lib/services/email/layout/typeIcons'

const SIZE = 45

const main = async () => {
  for (const type of Object.keys(EMAIL_ICON_TYPES) as EmailIconType[]) {
    const config = NOTIFICATION_TYPE_CONFIG[type]
    const color = EMAIL_ICON_TONES[EMAIL_ICON_TYPES[type]].glyph
    const svg = renderToStaticMarkup(
      createElement(config.icon, {
        size: SIZE,
        color,
        ...(config.iconFilled ? { fill: color } : {})
      })
    )
    const png = await sharp(Buffer.from(svg)).png().toBuffer()
    const file = path.join('public', getEmailIconPath(type))
    await writeFile(file, png)
    console.log(`Wrote ${file}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
