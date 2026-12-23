import fetchMock from 'jest-fetch-mock'

import {
  answerHostedBlueskyOAuthRequest,
  cancelHostedBlueskyMoveOut,
  copyHostedBlueskyMoveOutBlobs,
  createHostedBlueskyAppPassword,
  finishHostedBlueskyMoveOut,
  getHostedBlueskyAppPasswords,
  getHostedBlueskyMoveOut,
  getHostedBlueskyOAuthApps,
  publishHostedBlueskySpacesKey,
  reviewHostedBlueskySpacesKey,
  revokeHostedBlueskyAppPassword,
  sendHostedBlueskyMoveOutRepo,
  signOutHostedBlueskyOAuthApp,
  startHostedBlueskyMoveOut
} from './blueskyHosted'

describe('hosted Bluesky move', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
    fetchMock.doMock()
  })
  afterEach(() => {
    fetchMock.dontMock()
  })

  it('posts the start body to the move route', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ moveOut: null, state: {} }))
    await startHostedBlueskyMoveOut({
      pdsUrl: 'https://bsky.social',
      handle: 'alex.bsky.social',
      email: 'alex@example.com',
      password: 'hunter2',
      currentPassword: 'local-secret',
      inviteCode: 'code'
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/bluesky/hosted/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        step: 'start',
        pdsUrl: 'https://bsky.social',
        handle: 'alex.bsky.social',
        email: 'alex@example.com',
        password: 'hunter2',
        currentPassword: 'local-secret',
        inviteCode: 'code'
      })
    })
  })

  it('passes the cursor to the blobs step', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ copied: 1, failed: [], cursor: 'c2', done: false })
    )
    await copyHostedBlueskyMoveOutBlobs({ cursor: 'c1' })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/bluesky/hosted/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step: 'blobs', cursor: 'c1' })
    })
  })

  it('posts finish with the current password', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({
        movedTo: 'bsky.social',
        handle: 'alex.bsky.social',
        state: {}
      })
    )
    await finishHostedBlueskyMoveOut('hunter2')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/bluesky/hosted/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step: 'finish', currentPassword: 'hunter2' })
    })
  })

  it('cancels with DELETE and no body', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ cancelled: true }))
    await cancelHostedBlueskyMoveOut()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/bluesky/hosted/move', {
      method: 'DELETE'
    })
  })

  it('reads the move progress', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ progress: null, state: {} }))
    await getHostedBlueskyMoveOut()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/bluesky/hosted/move', {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
  })

  it('surfaces the server’s error message', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ error: 'Enter a valid email address.' }),
      { status: 422 }
    )
    await expect(sendHostedBlueskyMoveOutRepo()).rejects.toThrow(
      'Enter a valid email address.'
    )
  })
})

describe('hosted Bluesky Spaces key', () => {
  const PATH = '/api/v1/bluesky/hosted/spaces-key'

  beforeEach(() => {
    fetchMock.resetMocks()
    fetchMock.doMock()
  })
  afterEach(() => {
    fetchMock.dontMock()
  })

  it('reviews, then publishes what was reviewed with the password', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ prev: 'bafyprev' }))
    await expect(reviewHostedBlueskySpacesKey()).resolves.toEqual({
      prev: 'bafyprev'
    })
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step: 'review' })
    })

    fetchMock.mockResponseOnce(JSON.stringify({ available: true }))
    await expect(
      publishHostedBlueskySpacesKey({
        reviewedPrev: 'bafyprev',
        currentPassword: 'hunter2'
      })
    ).resolves.toEqual({ available: true })
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        step: 'publish',
        reviewedPrev: 'bafyprev',
        currentPassword: 'hunter2'
      })
    })
  })

  it('surfaces the server’s refusal', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ error: 'Review again.' }), {
      status: 409
    })
    await expect(reviewHostedBlueskySpacesKey()).rejects.toThrow(
      'Review again.'
    )
  })
})

describe('hosted Bluesky app passwords', () => {
  const PATH = '/api/v1/bluesky/hosted/app-passwords'
  const list = [
    { name: 'Phone', privileged: false, createdAt: 1, lastUsedAt: null }
  ]

  beforeEach(() => {
    fetchMock.resetMocks()
    fetchMock.doMock()
  })
  afterEach(() => {
    fetchMock.dontMock()
  })

  it('lists, creates and revokes through the app-passwords route', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ appPasswords: list }))
    await expect(getHostedBlueskyAppPasswords()).resolves.toEqual(list)
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })

    fetchMock.mockResponseOnce(JSON.stringify({ name: 'Phone' }))
    await createHostedBlueskyAppPassword({
      name: 'Phone',
      privileged: true,
      currentPassword: 'local-secret'
    })
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phone',
        privileged: true,
        currentPassword: 'local-secret'
      })
    })

    fetchMock.mockResponseOnce(JSON.stringify({ appPasswords: [] }))
    await expect(revokeHostedBlueskyAppPassword('Phone')).resolves.toEqual([])
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phone' })
    })
  })

  it('surfaces the server’s refusal', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ error: 'Current password is incorrect' }),
      { status: 403 }
    )
    await expect(
      createHostedBlueskyAppPassword({ name: 'Phone', privileged: false })
    ).rejects.toThrow('Current password is incorrect')
  })
})

describe('hosted Bluesky signed-in apps', () => {
  const PATH = '/api/v1/bluesky/hosted/oauth/apps'
  const apps = [
    {
      clientId: 'https://a.example/c.json',
      name: 'A',
      host: 'a.example',
      allowedAt: 1
    }
  ]

  beforeEach(() => {
    fetchMock.resetMocks()
    fetchMock.doMock()
  })
  afterEach(() => {
    fetchMock.dontMock()
  })

  it('lists and signs out through the apps route', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ apps }))
    await expect(getHostedBlueskyOAuthApps()).resolves.toEqual(apps)
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })

    fetchMock.mockResponseOnce(JSON.stringify({}))
    await expect(
      signOutHostedBlueskyOAuthApp('https://a.example/c.json')
    ).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenLastCalledWith(PATH, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'https://a.example/c.json' })
    })
  })

  it('posts allow with the did and deny without one', async () => {
    const CONSENT = '/api/v1/bluesky/hosted/oauth/consent'
    fetchMock.mockResponseOnce(JSON.stringify({ redirect: 'https://app/cb' }))
    await expect(
      answerHostedBlueskyOAuthRequest({
        requestUri: 'urn:r',
        decision: 'allow',
        did: 'did:plc:a'
      })
    ).resolves.toBe('https://app/cb')
    expect(fetchMock).toHaveBeenLastCalledWith(CONSENT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_uri: 'urn:r',
        decision: 'allow',
        did: 'did:plc:a'
      })
    })

    fetchMock.mockResponseOnce(JSON.stringify({ redirect: 'https://app/cb' }))
    await answerHostedBlueskyOAuthRequest({
      requestUri: 'urn:r',
      decision: 'deny'
    })
    expect(fetchMock).toHaveBeenLastCalledWith(CONSENT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_uri: 'urn:r', decision: 'deny' })
    })
  })

  it('surfaces the server’s refusal', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ error: 'Nope' }), {
      status: 403
    })
    await expect(getHostedBlueskyOAuthApps()).rejects.toThrow()
  })
})
