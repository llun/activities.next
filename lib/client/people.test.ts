import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'

import {
  getFollowSuggestions,
  getLocalDirectory,
  getPeopleToFollow
} from './people'

enableFetchMocks()

const account = (id: string) => ({ id, url: `https://llun.test/users/${id}` })

describe('client people module', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  it('reads the follow suggestions', async () => {
    fetchMock.mockResponseOnce(JSON.stringify([account('a')]))

    await expect(getFollowSuggestions(5)).resolves.toEqual([account('a')])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/suggestions?limit=5',
      expect.objectContaining({ method: 'GET' })
    )
  })

  it("reads this server's recently active accounts", async () => {
    fetchMock.mockResponseOnce(JSON.stringify([account('b')]))

    await expect(getLocalDirectory(5)).resolves.toEqual([account('b')])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/directory?local=true&order=active&limit=5',
      expect.objectContaining({ method: 'GET' })
    )
  })

  it('throws on a failed response', async () => {
    fetchMock.mockResponseOnce('{}', { status: 500 })

    await expect(getFollowSuggestions(5)).rejects.toThrow()
  })

  it('lists suggestions first, then local accounts, each once and never the viewer', async () => {
    fetchMock.mockResponses(
      [JSON.stringify([account('a'), account('b')]), { status: 200 }],
      [
        JSON.stringify([account('b'), account('me'), account('c')]),
        { status: 200 }
      ]
    )

    const people = await getPeopleToFollow(10, 'https://llun.test/users/me')

    expect(people.map((person) => person.id)).toEqual(['a', 'b', 'c'])
  })

  it('stops at the limit', async () => {
    fetchMock.mockResponses(
      [JSON.stringify([account('a')]), { status: 200 }],
      [JSON.stringify([account('b'), account('c')]), { status: 200 }]
    )

    const people = await getPeopleToFollow(2)

    expect(people.map((person) => person.id)).toEqual(['a', 'b'])
  })

  it('lists the local accounts when suggestions fail, and fails only when both do', async () => {
    fetchMock.mockResponses(
      ['', { status: 500 }],
      [JSON.stringify([account('c')]), { status: 200 }]
    )
    expect((await getPeopleToFollow(10)).map((person) => person.id)).toEqual([
      'c'
    ])

    fetchMock.mockResponses(['', { status: 500 }], ['', { status: 500 }])
    await expect(getPeopleToFollow(10)).rejects.toThrow()
  })
})
