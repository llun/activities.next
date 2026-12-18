import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { Section } from '@/lib/components/surface/Section'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getBlueskyAccountState } from '@/lib/services/bluesky/account'
import { getBlueskySharingState } from '@/lib/services/blueskySharing'
import { getHostedBlueskyAccountState } from '@/lib/services/pds/accounts'
import { listHostedAppPasswords } from '@/lib/services/pds/hostedAppPasswords'
import { backfillHostedBlueskyProfile } from '@/lib/services/pds/profile'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { BlueskyAccountForm } from './BlueskyAccountForm'
import { BlueskySharingForm } from './BlueskySharingForm'
import { HostedBlueskyForm } from './HostedBlueskyForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Other networks' }

const Page = async ({
  searchParams
}: {
  searchParams?: Promise<{ bluesky?: string | string[] }>
} = {}) => {
  const database = getDatabase()
  if (!database) throw new Error('Fail to load database')
  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor?.account) return redirect('/auth/signin')
  const callbackResult = (await searchParams)?.bluesky
  // Only whether the account has one: the date itself never reaches the client.
  const birthDate = await database.getAccountBirthDate({
    accountId: actor.account.id
  })

  // The hosted state first: it writes a hosted account's `bluesky_accounts`
  // row when one is missing, which "Your Bluesky account" then shows.
  const hostedState = await getHostedBlueskyAccountState({ database, actor })
  // A hosted account with no Bluesky profile record yet repairs itself here.
  await backfillHostedBlueskyProfile(database, actor)
  const [accountState, sharingState, { appPasswords }] = await Promise.all([
    getBlueskyAccountState(database, actor),
    getBlueskySharingState(database, actor),
    // Listed even while app sign-in is off, so they can still be revoked.
    hostedState.repo
      ? listHostedAppPasswords({ database, actor })
      : { appPasswords: [] }
  ])
  // A profile with its own Bluesky account has no use for Bridgy Fed; the
  // form stays while sharing is on or being set up, so it can be turned off.
  const showBridgyFed =
    accountState.account === null || sharingState.status !== 'Off'

  return (
    <div className="space-y-6">
      <PageHeader
        title="Other networks"
        description={
          showBridgyFed
            ? 'Use a Bluesky account of your own here, or let Bridgy Fed copy this profile’s public posts to Bluesky.'
            : 'Use a Bluesky account of your own here.'
        }
      />
      <Section
        title="Your Bluesky account"
        description="An account on bsky.social or any other Bluesky server."
      >
        <BlueskyAccountForm
          key={actor.id}
          initialState={accountState}
          callbackResult={
            typeof callbackResult === 'string' ? callbackResult : null
          }
        />
      </Section>
      {/* A profile the server no longer offers accounts to still sees the
          one it has, to turn it off or delete it. */}
      {hostedState.available || hostedState.repo ? (
        <Section
          title="Host my Bluesky account here"
          description={
            // Once the account exists the creation pitch has done its job.
            hostedState.available && !hostedState.repo
              ? `Create a Bluesky account on this server. Your posts reach Bluesky through ${hostedState.pdsHostname}.`
              : 'Your Bluesky account on this server.'
          }
        >
          <HostedBlueskyForm
            key={actor.id}
            initialState={hostedState}
            linked={
              accountState.account !== null &&
              accountState.account.authType !== 'hosted'
            }
            appPasswords={appPasswords}
            hasPassword={Boolean(actor.account.passwordHash)}
            showBirthDateHint={!birthDate}
          />
        </Section>
      ) : null}
      {showBridgyFed ? (
        <Section
          title="Share through Bridgy Fed"
          description="A separate service, not your own Bluesky account: Bridgy Fed copies this profile’s public posts to a bridged account that people on Bluesky can follow."
        >
          <BlueskySharingForm key={actor.id} initialState={sharingState} />
        </Section>
      ) : null}
    </div>
  )
}

export default Page
