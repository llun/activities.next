import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PreferencesSettings } from '@/lib/components/settings/PreferencesSettings'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { getLanguageOptions } from '@/lib/utils/language/languageOptions'
import { getPostingLanguage } from '@/lib/utils/postingLanguage'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Posting & reading'
}

const Page = async () => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const settings = await database.getActorSettings({ actorId: actor.id })
  const language = getPostingLanguage(settings?.defaultLanguage)

  return (
    <PreferencesSettings
      initialPreferences={{
        visibility: settings?.defaultPrivacy ?? 'public',
        quotePolicy: settings?.defaultQuotePolicy ?? 'public',
        sensitive: settings?.defaultSensitive ?? false,
        language,
        expandMedia: settings?.readingExpandMedia ?? 'default',
        expandSpoilers: settings?.readingExpandSpoilers ?? false,
        autoplayGifs: settings?.readingAutoplayGifs ?? false,
        showOwnPosts: settings?.readingShowOwnPosts ?? true,
        showOwnBoosts: settings?.readingShowOwnBoosts ?? false,
        showCounts: settings?.readingShowCounts ?? true
      }}
      // A stored code outside ISO 639-1 (zh-TW, fil) stays selectable, so
      // the select never shows it blank or rewrites it on save.
      languageOptions={getLanguageOptions(language)}
    />
  )
}

export default Page
