import {
  ArrowDownUp,
  CreditCard,
  KeyRound,
  Mail,
  MonitorSmartphone,
  Settings,
  Users
} from 'lucide-react'

import type {
  SectionNavFooter,
  SectionNavGroup
} from '@/lib/components/section-nav'
import { BILLING_PATH } from '@/lib/services/billing/plans'

// What an account's profiles share. Per-profile settings live in /settings,
// linked from the foot.
export const getAccountGroups = (
  info: { handle: string; profileCount: number } | null,
  // Whether the account is on a plan; nobody else hears of plans.
  hasPlan = false
): SectionNavGroup[] => [
  // Deliberately unheaded: on the index the identity card heads this list
  // (the page renders AccountIdentityCard above it).
  {
    items: [
      {
        name: 'Email & name',
        url: '/account/email',
        alsoMatches: ['/account/verify-email'],
        icon: <Mail />,
        description: 'Email address, account name, photo and birthdate'
      },
      {
        name: 'Password & sign-in',
        url: '/account/security',
        icon: <KeyRound />,
        description: 'Password, two-factor and passkeys'
      },
      {
        name: 'Sessions & apps',
        url: '/account/sessions',
        icon: <MonitorSmartphone />,
        description: 'Where you’re signed in, and connected apps'
      },
      {
        name: 'Profiles',
        url: '/account/profiles',
        icon: <Users />,
        description: info
          ? `${info.profileCount} ${info.profileCount === 1 ? 'profile' : 'profiles'}: switch, set the default, add one`
          : 'Switch, set the default, add one'
      },
      ...(hasPlan
        ? [
            {
              name: 'Plan & payment',
              url: BILLING_PATH,
              icon: <CreditCard />,
              description: 'Your membership, the next payment and your card'
            }
          ]
        : []),
      {
        name: 'Import and export',
        url: '/account/import-export',
        icon: <ArrowDownUp />,
        description: 'Download your archive, import posts and spreadsheets'
      }
    ]
  }
]

export const getAccountFooter = (handle?: string): SectionNavFooter => ({
  heading: 'For this profile',
  item: {
    name: handle ? `Settings for ${handle}` : 'Settings',
    url: '/settings',
    icon: <Settings />,
    description: 'Appearance, notifications, privacy and more'
  }
})
