import type { LocalSignIn } from '@/lib/components/remote-follow/remote-follow-dialog'
import type { Database } from '@/lib/database/types'
import { getDomainDisplayName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'

// This server as the signed-out Follow dialog names it: the visited domain's
// name, as the sign-in page shows it, and whether it takes sign-ups there.
export const getLocalSignIn = async (
  database: Database
): Promise<LocalSignIn> => {
  const [identity, signUp] = await Promise.all([
    getVisitedDomainIdentity(),
    getVisitedSignUpDomain(database)
  ])
  return {
    serviceName: getDomainDisplayName(identity),
    signUpOpen: signUp.open
  }
}
