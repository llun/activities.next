'use client'

import {
  Bird,
  Camera,
  FolderOpen,
  Images,
  ListChecks,
  Lock,
  MapPin,
  Target
} from 'lucide-react'
import { FC, ReactNode } from 'react'

import {
  PageHeader,
  PageHeaderSectionProvider
} from '@/lib/components/page-header'
import { SectionNavDropdown } from '@/lib/components/section-nav-dropdown'
import type { SectionNavGroup } from '@/lib/components/section-nav-shared'

interface Props {
  children: ReactNode
}

const groups: SectionNavGroup[] = [
  {
    items: [
      { name: 'Subjects', url: '/gallery', icon: <Bird /> },
      { name: 'All media', url: '/gallery/media', icon: <Images /> },
      { name: 'Albums', url: '/gallery/albums', icon: <FolderOpen /> },
      { name: 'Map', url: '/gallery/map', icon: <MapPin /> },
      { name: 'Life list', url: '/gallery/life-list', icon: <ListChecks /> },
      { name: 'Suggestions', url: '/gallery/suggestions', icon: <Target /> },
      { name: 'Gear', url: '/gallery/gear', icon: <Camera /> },
      { name: 'Privacy', url: '/gallery/privacy', icon: <Lock /> }
    ]
  }
]

const Layout: FC<Props> = ({ children }) => {
  // Wide-column marker: every gallery route renders `data-gallery-wide`,
  // which app/globals.css reads to widen the content column (and with it the
  // Gallery title band) to 1120px, so the header and dropdown never shift
  // between pages; Privacy keeps its form narrow inside it.

  return (
    <>
      {/* Shared section header, outside the section provider like Fitness, so
          the section reads like Settings and the other top-level routes.
          Per-page titles render below in section mode. */}
      <PageHeader
        title="Gallery"
        description="Your photos and videos, by subject, place and gear."
      />
      <PageHeaderSectionProvider>
        <div
          data-page-slot=""
          className="w-full pt-4 max-md:pt-0"
          data-gallery-wide
        >
          <SectionNavDropdown label="Gallery" groups={groups} />

          <div data-page-slot="whole" className="min-w-0">
            {children}
          </div>
        </div>
      </PageHeaderSectionProvider>
    </>
  )
}

export default Layout
