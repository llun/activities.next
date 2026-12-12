'use client'

import intersection from 'lodash/intersection'
import { Check, ChevronDown } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody
} from '@/app/(nosidebar)/AuthCard'
import {
  type OAuthConsentResponse,
  submitOAuthConsent,
  switchActor
} from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { Label } from '@/lib/components/ui/label'
import { UsableScopes } from '@/lib/types/database/oauthScopes'
import type { ActorEmojiTag } from '@/lib/types/domain/actor'

import { buildOAuthAuthorizePath, buildOAuthQuery } from './authorizeQuery'
import type { SearchParams } from './types'

interface AccountSummary {
  email: string
  name?: string | null
  iconUrl?: string | null
}

// Everything this card receives is serialized into the RSC payload sent to
// the browser, so the page passes these minimal shapes rather than the stored
// rows: a full Actor carries its ActivityPub signing `privateKey` and its
// Account (password hash, verification codes), and a Client row carries the
// client secret hash. None of that may reach the client.
export interface AuthorizeClientSummary {
  name?: string | null
  website?: string | null
}

export interface AuthorizeActorOption {
  id: string
  username: string
  domain: string
  name?: string
  iconUrl?: string
  tags?: ActorEmojiTag[]
}

// Scopes that never act through, or disclose, an ActivityPub actor. `openid`
// authenticates the account (the id_token `sub` is the account id) and
// `email` is an account claim. Every other scope is bound to the actor the
// grant records: API scopes act as it, and `profile` discloses its name,
// handle and avatar through /oauth/userinfo.
const ACCOUNT_ONLY_SCOPES = new Set(['openid', 'email'])

interface Props {
  client: AuthorizeClientSummary
  searchParams: SearchParams
  actors: AuthorizeActorOption[]
  account: AccountSummary
  currentActorId: string
  /** The brand mark above the title (an absolute URL on the configured host). */
  logoSrc?: string
  navigate?: (url: string) => void
}

export type ConsentResponse = OAuthConsentResponse

export const getConsentRedirectUrl = (data: OAuthConsentResponse) => {
  const redirectUrl = data.url ?? data.redirect_uri
  if (!redirectUrl) return undefined

  try {
    const parsed = new URL(redirectUrl)
    if (['javascript:', 'data:', 'vbscript:'].includes(parsed.protocol)) {
      return undefined
    }
    return parsed.toString()
  } catch {
    // Invalid redirect response; fall through to the existing error handling.
  }

  return undefined
}

const getCurrentOAuthQuery = (fallbackSearchParams: SearchParams) => {
  if (typeof window === 'undefined') {
    return buildOAuthQuery(fallbackSearchParams)
  }

  const currentQuery = window.location.search.slice(1)
  return currentQuery || buildOAuthQuery(fallbackSearchParams)
}

const navigateTo = (url: string) => {
  window.location.href = url
}

export const AuthorizeCard: FC<Props> = ({
  searchParams,
  client,
  actors,
  account,
  currentActorId,
  logoSrc,
  navigate = navigateTo
}) => {
  const requestedScopes = searchParams.scope.split(' ')
  const router = useRouter()
  const availabledScopes = intersection(UsableScopes, requestedScopes)
  // An OIDC authentication request is identified by the `openid` scope (OIDC
  // Core §3.1.2.1). Such a request authenticates the owning account, not a
  // chosen ActivityPub persona — the id_token/userinfo `sub` is always the
  // account id — so the consent screen shows the fixed account identity.
  const isOidc = requestedScopes.includes('openid')
  // Approving binds the grant to the selected actor, so whenever a requested
  // scope is actor-bound the user must see — and be able to change — which
  // actor that is, even on the OIDC sign-in screen. A pure sign-in
  // (openid/email only) keeps the account-only framing.
  const isActorBound = availabledScopes.some(
    (scope) => !ACCOUNT_ONLY_SCOPES.has(scope)
  )
  const showActorPicker = actors.length > 1 && (!isOidc || isActorBound)
  const accountDisplayName = account.name?.trim() || account.email
  const [selectedActorId, setSelectedActorId] = useState(currentActorId)
  const [isSwitching, setIsSwitching] = useState(false)
  const [submittingAction, setSubmittingAction] = useState<
    'approve' | 'deny' | null
  >(null)
  const isSubmitting = submittingAction !== null

  const selectedActor =
    actors.find((a) => a.id === selectedActorId) || actors[0]

  const getAvatarInitial = (username: string) => {
    if (!username) return '?'
    // Spread to the first code point so a surrogate-pair glyph (emoji or a
    // non-BMP character starting a name) isn't sliced into a broken half.
    return [...username][0].toUpperCase()
  }

  const getHandle = (actor: AuthorizeActorOption) =>
    `@${actor.username}@${actor.domain}`

  const handleActorChange = async (actorId: string) => {
    if (actorId === selectedActorId || isSwitching) return

    setIsSwitching(true)
    try {
      const ok = await switchActor({ actorId })
      if (ok) {
        setSelectedActorId(actorId)
      }
    } catch {
      // Network error — silently ignore; the UI remains on the current actor
    } finally {
      setIsSwitching(false)
    }
  }

  const persistSelectedActor = async () =>
    switchActor({ actorId: selectedActorId })

  const redirectWithError = (error: string) => {
    const redirectUri = searchParams.redirect_uri
    if (redirectUri) {
      try {
        const errorUrl = new URL(redirectUri)
        errorUrl.searchParams.set('error', error)
        if (searchParams.state) {
          errorUrl.searchParams.set('state', searchParams.state)
        }
        navigate(errorUrl.toString())
        return
      } catch {
        // Malformed redirect_uri — fall through to router push
      }
    }
    router.push(client.website ?? '/')
  }

  const isExpiredConsentError = (error: unknown) =>
    error instanceof ApiRequestError && error.message === 'invalid_signature'

  const handleApprove = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submittingAction || isSwitching) return
    setSubmittingAction('approve')

    const formData = new FormData(e.currentTarget)
    const selectedScopes = formData.getAll('scope') as string[]

    try {
      if (!(await persistSelectedActor())) {
        redirectWithError('server_error')
        return
      }

      const data = await submitOAuthConsent({
        accept: true,
        scope: selectedScopes.join(' '),
        oauth_query: getCurrentOAuthQuery(searchParams)
      })

      const redirectUrl = getConsentRedirectUrl(data)
      if (redirectUrl) {
        navigate(redirectUrl)
        return
      }

      redirectWithError('server_error')
    } catch (error) {
      if (isExpiredConsentError(error)) {
        // prompt=consent prevents silently issuing a code; narrowed scopes
        // carry over so the reloaded boxes match the visitor's choice.
        navigate(
          buildOAuthAuthorizePath({
            ...searchParams,
            prompt: 'consent',
            scope: selectedScopes.join(' ') || searchParams.scope,
            sig: undefined,
            exp: undefined
          })
        )
        return
      }
      redirectWithError('server_error')
    } finally {
      setSubmittingAction(null)
    }
  }

  const handleDeny = async () => {
    if (submittingAction || isSwitching) return
    setSubmittingAction('deny')
    try {
      const data = await submitOAuthConsent({
        accept: false,
        oauth_query: getCurrentOAuthQuery(searchParams)
      })
      const redirectUrl = getConsentRedirectUrl(data)
      if (redirectUrl) {
        navigate(redirectUrl)
        return
      }
      // Denial processed but no redirect — use access_denied
      redirectWithError('access_denied')
      return
    } catch (error) {
      // Honour the refusal here: restarting could turn a Deny into a grant.
      redirectWithError(
        isExpiredConsentError(error) ? 'access_denied' : 'server_error'
      )
    } finally {
      setSubmittingAction(null)
    }
  }

  return (
    <AuthCard
      logoSrc={logoSrc}
      // OIDC requests are authentication ("Sign in with …") flows, so they get
      // sign-in framing instead of the OAuth resource-grant copy.
      title={
        isOidc
          ? `Sign in to ${client.name || 'this application'}`
          : 'Authorization required'
      }
      description={
        isOidc ? (
          <>
            <strong>{client.name || 'This application'}</strong> wants to verify
            your identity using your account. It is a third-party application.{' '}
            <strong>Only continue if you trust it.</strong>
          </>
        ) : (
          <>
            <strong>{client.name || 'This application'}</strong> would like
            permission to access your account. It is a third-party application.{' '}
            <strong>
              If you do not trust it, then you should not authorize it.
            </strong>
          </>
        )
      }
    >
      <form onSubmit={handleApprove}>
        <AuthCardBody>
          {isOidc && (
            <div className="space-y-2">
              {/* Informational caption — not a form-control label, so a <p>
                    rather than <Label> (which would label nothing). */}
              <p className="text-sm font-medium text-muted-foreground">
                Signed in as
              </p>
              <div className="flex w-full items-center gap-3">
                <Avatar className="h-10 w-10" aria-hidden="true">
                  {account.iconUrl && <AvatarImage src={account.iconUrl} />}
                  <AvatarFallback className="bg-(--skeleton) font-semibold text-muted-foreground dark:bg-input-surface">
                    {getAvatarInitial(accountDisplayName)}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 overflow-hidden">
                  <p className="text-sm font-medium truncate">
                    {accountDisplayName}
                  </p>
                  {/* Show the email as a secondary line only when a distinct
                        name is the primary identity. Covers name=null, blank,
                        and name===email (which would otherwise render twice).
                        The comparison is case-insensitive because emails
                        are. */}
                  {accountDisplayName.toLowerCase() !==
                    account.email.toLowerCase() && (
                    <p className="text-xs text-muted-foreground truncate">
                      {account.email}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {showActorPicker && (
            <FormRow
              stacked
              className="p-0"
              label="Authorize as"
              htmlFor="authorizeActorTrigger"
            >
              {({ labelledBy }) => (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      id="authorizeActorTrigger"
                      // The row's label and the actor shown.
                      aria-labelledby={`${labelledBy} authorizeActorValue`}
                      className="border-input bg-background hover:bg-muted flex h-(--control-h) w-full items-center gap-2 rounded-md border px-3 py-1 text-left text-base shadow-[inset_0_1px_0_hsl(0_0%_0%/0.04)] transition-[color,box-shadow] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm outline-none focus-visible:outline-none focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText]"
                      disabled={isSwitching}
                    >
                      <Avatar className="size-6">
                        {selectedActor?.iconUrl && (
                          <AvatarImage src={selectedActor.iconUrl} />
                        )}
                        <AvatarFallback className="bg-(--skeleton) text-xs font-semibold text-muted-foreground dark:bg-input-surface">
                          {getAvatarInitial(selectedActor?.username || '')}
                        </AvatarFallback>
                      </Avatar>
                      <span
                        id="authorizeActorValue"
                        className="flex min-w-0 flex-1 items-baseline gap-1.5"
                      >
                        <span className="min-w-0 truncate">
                          <ActorDisplayName
                            name={
                              selectedActor?.name || selectedActor?.username
                            }
                            tags={selectedActor?.tags}
                          />
                        </span>
                        <span className="text-muted-foreground min-w-0 shrink-[999] truncate text-xs">
                          {selectedActor && getHandle(selectedActor)}
                        </span>
                      </span>
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-[var(--radix-dropdown-menu-trigger-width)]"
                  >
                    {actors.map((actor) => (
                      <DropdownMenuItem
                        key={actor.id}
                        onClick={() => handleActorChange(actor.id)}
                        disabled={isSwitching}
                        className="flex items-center gap-3"
                      >
                        <Avatar className="size-6">
                          {actor.iconUrl && <AvatarImage src={actor.iconUrl} />}
                          <AvatarFallback className="bg-(--skeleton) text-xs font-semibold text-muted-foreground dark:bg-input-surface">
                            {getAvatarInitial(actor.username)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex-1 overflow-hidden">
                          <p className="text-sm font-medium truncate">
                            <ActorDisplayName
                              name={actor.name || actor.username}
                              tags={actor.tags}
                            />
                          </p>
                          <p className="text-xs text-muted-foreground truncate">
                            {getHandle(actor)}
                          </p>
                        </div>
                        {actor.id === selectedActorId && (
                          <Check className="h-4 w-4 text-primary" />
                        )}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </FormRow>
          )}

          <div className="space-y-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              Review permissions
            </h2>
            <div className="space-y-3">
              {availabledScopes.map((scope) => {
                // `openid` is what makes this an OIDC authentication request and
                // gates id_token issuance, so it must not be strippable. Render
                // it locked (disabled + checked) and submit it via a hidden
                // field so a disabled checkbox (which a browser omits from form
                // data) can't silently drop it. Optional OIDC scopes
                // (profile/email) stay user-toggleable.
                const lockedOidcScope = isOidc && scope === 'openid'
                return (
                  <div key={scope} className="flex items-center space-x-2">
                    <Checkbox
                      // `peer` lets the label below dim for a locked scope;
                      // the 14 px tick is the consent card's own check size.
                      className="peer bg-[length:14px_14px]"
                      // A disabled control is omitted from form submission, but
                      // also drop the name so a non-standard serializer can't
                      // double-submit `openid` alongside the hidden field.
                      name={lockedOidcScope ? undefined : 'scope'}
                      value={scope}
                      id={`scope-${scope}`}
                      defaultChecked
                      disabled={lockedOidcScope}
                    />
                    {lockedOidcScope && (
                      <input type="hidden" name="scope" value={scope} />
                    )}
                    <Label
                      htmlFor={`scope-${scope}`}
                      className="text-sm font-normal leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                    >
                      {scope}
                    </Label>
                  </div>
                )
              })}
            </div>
          </div>
        </AuthCardBody>

        <AuthCardActions>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              variant="outline"
              type="button"
              onClick={handleDeny}
              disabled={isSubmitting || isSwitching}
            >
              {submittingAction === 'deny' ? 'Denying…' : 'Deny'}
            </Button>
            <Button
              className="flex-1"
              type="submit"
              disabled={isSubmitting || isSwitching}
            >
              {submittingAction === 'approve' ? 'Approving…' : 'Approve'}
            </Button>
          </div>
        </AuthCardActions>
      </form>
    </AuthCard>
  )
}
