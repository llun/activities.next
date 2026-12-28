import fetchMock from 'jest-fetch-mock'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  getUnreadNotificationsCount,
  markNotificationsRead
} from './notifications'

describe('notifications client module', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  describe('markNotificationsRead', () => {
    it('sends notification IDs and returns true on success', async () => {
      fetchMock.mockResponseOnce('{}', { status: 200 })

      const result = await markNotificationsRead({
        notificationIds: ['notif-1', 'notif-2']
      })

      expect(result).toBe(true)
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/notifications/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notification_ids: ['notif-1', 'notif-2']
        })
      })
    })

    it('returns false when response is not ok', async () => {
      fetchMock.mockResponseOnce('Unauthorized', { status: 401 })

      const result = await markNotificationsRead({
        notificationIds: ['notif-1']
      })

      expect(result).toBe(false)
    })
  })

  describe('getUnreadNotificationsCount', () => {
    const expectedActorId = 'https://llun.test/users/alice'

    it('asks for the count of the profile shown, never from a cache', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ count: 7 }))

      expect(await getUnreadNotificationsCount({ expectedActorId })).toBe(7)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/notifications/unread_count?limit=1000',
        {
          cache: 'no-store',
          headers: { 'Activities-Expected-Actor': expectedActorId },
          signal: undefined
        }
      )
    })

    it('throws the status when the server refuses', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ error: 'Signed in as a different profile' }),
        { status: 409 }
      )

      await expect(
        getUnreadNotificationsCount({ expectedActorId })
      ).rejects.toMatchObject({ status: 409 })
    })

    it('throws on an answer without a count', async () => {
      fetchMock.mockResponseOnce('{}')

      await expect(
        getUnreadNotificationsCount({ expectedActorId })
      ).rejects.toThrow('Unreadable unread count')
    })
  })
})
