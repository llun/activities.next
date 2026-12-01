import { readFileSync } from 'node:fs'
import path from 'node:path'

// Targets scrolled into view under a sticky section header must also clear
// the connection status strip that header carries from md up (45px or more,
// in `--status-strip-h`), or they land under it while offline.
const TARGETS = [
  'app/(timeline)/settings/networks/HostedBlueskyForm.tsx',
  'lib/components/admin-announcements/AnnouncementsPanel.tsx',
  'lib/components/settings/profile/FeaturedTagsSection.tsx'
]

describe('scroll targets under a sticky section header', () => {
  it.each(TARGETS)(
    '%s adds the status strip to its md scroll margin',
    (file) => {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8')
      expect(source).toMatch(
        /md:scroll-mt-\[calc\(\d+rem\+var\(--status-strip-h,0px\)\)\]/
      )
    }
  )
})
