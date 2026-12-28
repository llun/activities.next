import { EXPECTED_ACTOR_HEADER } from '@/lib/services/statuses/expectedActor'
import type { DirectConversation } from '@/lib/types/database/operations'
import type { Status } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { throwApiError } from './http'

interface AsActor {
  /** The profile the page shows: signed in as another one, the server answers 409. */
  expectedActorId: string
}

const headersFor = (expectedActorId: string) => ({
  Accept: 'application/json',
  [EXPECTED_ACTOR_HEADER]: expectedActorId
})

export type DirectConversationView = DirectConversation & {
  accounts: MastodonAccount[]
}

export interface GetConversationsParams extends AsActor {
  limit?: number
  maxId?: string
  minId?: string
}

export interface GetConversationsResult {
  conversations: DirectConversationView[]
}

export const getConversations = async ({
  limit,
  maxId,
  minId,
  expectedActorId
}: GetConversationsParams): Promise<GetConversationsResult> => {
  const url = new URL(`${window.origin}/api/v1/conversations`)
  url.searchParams.set('format', 'activities_next')
  if (limit !== undefined) url.searchParams.set('limit', `${limit}`)
  if (maxId) url.searchParams.set('max_id', maxId)
  if (minId) url.searchParams.set('min_id', minId)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: headersFor(expectedActorId)
  })
  if (!response.ok) {
    return throwApiError(response, 'Failed to load conversations')
  }

  const data = (await response.json()) as Partial<GetConversationsResult>
  return { conversations: data.conversations ?? [] }
}

export interface GetConversationStatusesParams extends AsActor {
  conversationId: string
  maxStatusId?: string
  minStatusId?: string
  limit?: number
  signal?: AbortSignal
}

export interface GetConversationStatusesResult {
  statuses: Status[]
  nextMaxStatusId: string | null
}

export const getConversationStatuses = async ({
  conversationId,
  maxStatusId,
  minStatusId,
  limit,
  signal,
  expectedActorId
}: GetConversationStatusesParams): Promise<GetConversationStatusesResult> => {
  const url = new URL(
    `${window.origin}/api/v1/conversations/${conversationId}/statuses`
  )
  url.searchParams.set('format', 'activities_next')
  if (maxStatusId) url.searchParams.set('max_id', maxStatusId)
  if (minStatusId) url.searchParams.set('min_id', minStatusId)
  if (limit) url.searchParams.set('limit', `${limit}`)

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: headersFor(expectedActorId),
    signal
  })
  if (!response.ok) return throwApiError(response, 'Failed to load messages')

  const data = (await response.json()) as Partial<GetConversationStatusesResult>
  return {
    statuses: data.statuses ?? [],
    nextMaxStatusId: data.nextMaxStatusId ?? null
  }
}

export interface MarkConversationReadParams extends AsActor {
  conversationId: string
}

export const markConversationRead = async ({
  conversationId,
  expectedActorId
}: MarkConversationReadParams): Promise<boolean> => {
  const response = await fetch(`/api/v1/conversations/${conversationId}/read`, {
    method: 'POST',
    headers: headersFor(expectedActorId)
  })
  return response.ok
}

export interface HideConversationParams extends AsActor {
  conversationId: string
}

export const hideConversation = async ({
  conversationId,
  expectedActorId
}: HideConversationParams): Promise<boolean> => {
  const response = await fetch(`/api/v1/conversations/${conversationId}`, {
    method: 'DELETE',
    headers: headersFor(expectedActorId)
  })
  return response.ok
}
