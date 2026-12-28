import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'

import type { Status } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { generatePublicId } from '@/lib/utils/publicId'
import { urlToId } from '@/lib/utils/urlToId'

import { createDirectMessage } from './directMessages'
import type { CreateDirectMessageParams } from './directMessages'

enableFetchMocks()

describe('client directMessages module', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  describe('createDirectMessage', () => {
    it('throws when message is empty or whitespace only', async () => {
      await expect(
        createDirectMessage({
          currentActorId: 'https://local.example/users/me',
          idempotencyKey: 'key-1',
          bareAcctHost: 'local.example',
          message: '   ',
          recipients: [
            {
              id: 'acc-1',
              username: 'ada',
              acct: 'ada'
            } as MastodonAccount
          ]
        })
      ).rejects.toThrow('Message must not be empty')
    })

    it('throws when recipients list is empty and no replyStatus is provided', async () => {
      await expect(
        createDirectMessage({
          currentActorId: 'https://local.example/users/me',
          idempotencyKey: 'key-1',
          bareAcctHost: 'local.example',
          message: 'hello',
          recipients: []
        })
      ).rejects.toThrow('At least one recipient is required')
    })

    it('sends direct message without replyStatus', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'status-1',
          uri: 'https://local.example/statuses/1'
        }),
        {
          status: 200
        }
      )

      const recipient = {
        id: 'acc-1',
        username: 'ada',
        acct: 'ada@example.com'
      } as MastodonAccount

      const result = await createDirectMessage({
        currentActorId: 'https://local.example/users/me',
        idempotencyKey: 'key-1',
        bareAcctHost: 'local.example',
        message: 'Hello Ada',
        recipients: [recipient]
      })

      expect(result).toEqual({
        id: 'status-1',
        uri: 'https://local.example/statuses/1'
      })
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/statuses',
        expect.objectContaining({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': 'key-1',
            'Activities-Expected-Actor': 'https://local.example/users/me'
          },
          body: JSON.stringify({
            status: '@ada@example.com Hello Ada',
            visibility: 'direct'
          })
        })
      )
    })

    describe('a reply', () => {
      const ME = 'https://local.example/users/me'
      const ADA = 'https://local.example/users/ada'
      const BEA = 'https://remote.example/users/bea'
      const ada = {
        id: generatePublicId(),
        uri: ADA,
        url: 'https://local.example/@ada',
        username: 'ada',
        acct: 'ada'
      } as MastodonAccount
      const bea = {
        id: generatePublicId(),
        uri: BEA,
        url: 'https://remote.example/@bea',
        username: 'bea',
        acct: 'bea@remote.example'
      } as MastodonAccount
      const parent = (actorId: string, to: string[]) =>
        ({
          id: `${actorId}/statuses/1`,
          actorId,
          to,
          cc: []
        }) as unknown as Status

      const sentText = async (
        params: Pick<
          CreateDirectMessageParams,
          'message' | 'recipients' | 'replyStatus'
        > & { bareAcctHost?: string }
      ) => {
        fetchMock.mockResponseOnce(JSON.stringify({ uri: 'sent' }))
        await createDirectMessage({
          bareAcctHost: 'local.example',
          ...params,
          currentActorId: ME,
          idempotencyKey: 'key-1'
        })
        const body = JSON.parse(fetchMock.mock.lastCall?.[1]?.body as string)
        expect(body).toMatchObject({
          visibility: 'direct',
          in_reply_to_id: params.replyStatus?.id
        })
        return body.status
      }

      it.each([
        ['yourself', parent(ME, [ADA, BEA])],
        ['one of them', parent(ADA, [ME, BEA])]
      ])(
        'names everyone in a group when it answers %s',
        async (_name, replyStatus) => {
          expect(
            await sentText({
              message: 'hello',
              recipients: [ada, bea],
              replyStatus
            })
          ).toBe('@ada@local.example @bea@remote.example hello')
        }
      )

      it('names the domain of a bare handle, whatever domain it is written from', async () => {
        expect(
          await sentText({
            message: 'hello',
            recipients: [{ ...ada, uri: 'https://old.example/users/ada' }, bea],
            replyStatus: parent(ME, []),
            // The configured host may carry a scheme.
            bareAcctHost: 'https://primary.example:3000'
          })
        ).toBe('@ada@primary.example:3000 @bea@remote.example hello')
      })

      it.each([
        ['their message', parent(ADA, [ME])],
        ['your own', parent(ME, [ADA])]
      ])(
        'adds no mention with one person when it answers %s',
        async (_name, replyStatus) => {
          expect(
            await sentText({ message: 'hello', recipients: [ada], replyStatus })
          ).toBe('hello')
        }
      )

      it('names the one person when the text mentions someone else, who would get it alone', async () => {
        expect(
          await sentText({
            message: 'ask @bea@remote.example',
            recipients: [ada],
            replyStatus: parent(ME, [ADA])
          })
        ).toBe('@ada@local.example ask @bea@remote.example')
      })

      it('knows a person by an account id that is an address', async () => {
        expect(
          await sentText({
            message: 'hello',
            recipients: [
              {
                ...ada,
                uri: undefined,
                id: urlToId(ADA)
              } as unknown as MastodonAccount
            ],
            replyStatus: parent(ME, [ADA])
          })
        ).toBe('hello')
      })
    })

    it('throws when the status creation fails', async () => {
      fetchMock.mockResponseOnce('Forbidden', { status: 403 })

      await expect(
        createDirectMessage({
          currentActorId: 'https://local.example/users/me',
          idempotencyKey: 'key-1',
          bareAcctHost: 'local.example',
          message: 'hello',
          recipients: [{ id: 'acc-1', username: 'ada' } as MastodonAccount]
        })
      ).rejects.toMatchObject({ status: 403 })
    })
  })
})
