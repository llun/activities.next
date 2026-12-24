'use client'

import {
  Activity,
  ChartLine,
  Files,
  Flame,
  HeartPulse,
  Lock,
  Plug,
  Route,
  Trophy,
  Wrench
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
      { name: 'Overview', url: '/fitness', icon: <Activity /> },
      { name: 'Records', url: '/fitness/records', icon: <Trophy /> },
      { name: 'Training', url: '/fitness/training', icon: <ChartLine /> },
      { name: 'Gear', url: '/fitness/gear', icon: <Wrench /> },
      { name: 'Heatmaps', url: '/fitness/heatmap', icon: <Flame /> },
      { name: 'Routes', url: '/fitness/routes', icon: <Route /> },
      { name: 'Files', url: '/fitness/files', icon: <Files /> },
      { name: 'Zones', url: '/fitness/zones', icon: <HeartPulse /> },
      { name: 'Privacy', url: '/fitness/privacy', icon: <Lock /> },
      { name: 'Connections', url: '/fitness/connections', icon: <Plug /> }
    ]
  }
]

const Layout: FC<Props> = ({ children }) => {
  return (
    <>
      {/* Shared section header — sticky chrome, outside the section provider, so
          the fitness section reads like Settings and the other top-level routes.
          Per-page titles ("Overview", "Files", …) render below in section mode. */}
      <PageHeader
        title="Fitness"
        description="Your training activity and settings."
      />
      <PageHeaderSectionProvider>
        <div data-page-slot="" className="w-full pt-4 max-md:pt-0">
          {/* Dropdown sub-navigation on every breakpoint (desktop included) so
              the content always gets the full width — no vertical rail. */}
          <SectionNavDropdown label="Fitness" groups={groups} />

          <div data-page-slot="whole" className="min-w-0">
            {children}
          </div>
        </div>
      </PageHeaderSectionProvider>
    </>
  )
}

export default Layout
