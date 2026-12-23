import {
  appealHeldPost,
  deleteHeldPost,
  releaseHeldPost,
  upholdHeldPost
} from './heldPosts'
import { ApiRequestError, getHeldPost } from './http'

describe('held posts client', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  it('sends a note, and passes on why it was refused', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: 'held-1' }))
    await expect(appealHeldPost('held-1', 'Film')).resolves.toEqual({
      id: 'held-1'
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/held_posts/held-1/appeal',
      expect.objectContaining({ body: JSON.stringify({ text: 'Film' }) })
    )
    fetchMock.mockResponseOnce(JSON.stringify({ error: 'Appealed already' }), {
      status: 422
    })
    await expect(appealHeldPost('held-1', 'Film')).rejects.toThrow(
      'Appealed already'
    )
  })

  it('takes a post that is gone as deleted, but no other failure', async () => {
    fetchMock.mockResponseOnce('{}', { status: 404 })
    await expect(deleteHeldPost('held-1')).resolves.toBeUndefined()
    fetchMock.mockResponseOnce('{}', { status: 500 })
    await expect(deleteHeldPost('held-1')).rejects.toThrow(
      'Failed to delete the post'
    )
  })

  it.each([
    ['release', releaseHeldPost],
    ['uphold', upholdHeldPost]
  ])('asks to %s a post', async (action, decide) => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: 'held-1' }))
    await decide('held-1')
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/admin/held_posts/held-1/${action}`,
      expect.objectContaining({ method: 'POST' })
    )
  })
})

describe('getHeldPost', () => {
  const held = { held_post: { id: 'held-1', state: 'held' } }

  it('finds the post a check kept back in the answer to a create', () => {
    expect(
      getHeldPost(new ApiRequestError('Saved', 422, undefined, held))
    ).toEqual({ id: 'held-1', state: 'held' })
  })

  it.each([
    ['another refusal', new ApiRequestError('Too long', 422, undefined, {})],
    ['another status', new ApiRequestError('Oops', 500, undefined, held)],
    ['another error', new Error('offline')]
  ])('finds none in %s', (_, error) => {
    expect(getHeldPost(error)).toBeNull()
  })
})
