import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { Status } from '@/lib/types/domain/status'

import { getActualStatus, processStatusText } from './processStatusText'

describe('processStatusText', () => {
  const mockHost = TEST_DOMAIN
  const { database, prepare } = createTestDatabase()
  let noteStatus: Status
  let announceStatus: Status

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)

    noteStatus = (await database.getStatus({
      statusId: `${ACTOR1_ID}/statuses/post-1`,
      withReplies: false
    })) as Status

    announceStatus = (await database.getStatus({
      statusId: `${ACTOR2_ID}/statuses/post-3`,
      withReplies: false
    })) as Status
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterAll(async () => {
    if (!database) return
    await database.destroy()
  })

  describe('getActualStatus', () => {
    it('returns the original status for Announce type', () => {
      const result = getActualStatus(announceStatus)
      expect(result).not.toBe(announceStatus)
      expect(result.id).not.toBe(announceStatus.id)
    })

    it('returns the same status for non-Announce types', () => {
      const result = getActualStatus(noteStatus)
      expect(result).toBe(noteStatus)
      expect(result.id).toBe(noteStatus.id)
    })
  })

  describe('processStatusText', () => {
    it('processes local actor status with markdown conversion', async () => {
      const localStatus = await database.createNote({
        id: `${ACTOR1_ID}/statuses/markdown-test`,
        url: `${ACTOR1_ID}/statuses/markdown-test`,
        actorId: ACTOR1_ID,
        text: 'Status with **markdown**',
        to: [],
        cc: []
      })

      const result = processStatusText(mockHost, localStatus)

      expect(result).toBe('<p>Status with <strong>markdown</strong></p>')
    })

    it('links hashtags and mentions absolutely on the given host', async () => {
      const localStatus = await database.createNote({
        id: `${ACTOR1_ID}/statuses/markdown-tag-test`,
        url: `${ACTOR1_ID}/statuses/markdown-tag-test`,
        actorId: ACTOR1_ID,
        text: 'Hi @bob@my-server.social #world',
        to: [],
        cc: []
      })

      const result = processStatusText(mockHost, localStatus)

      // Clients resolve nothing: the Mastodon API's `content` is absolute.
      expect(result).toContain(`href="https://${mockHost}/tags/world"`)
      expect(result).toContain(
        `href="https://${mockHost}/@bob@my-server.social"`
      )
      expect(result).not.toContain('href="/')
    })

    it('strips unsafe markdown link schemes from local actor statuses', async () => {
      const localStatus = await database.createNote({
        id: `${ACTOR1_ID}/statuses/markdown-javascript-link-test`,
        url: `${ACTOR1_ID}/statuses/markdown-javascript-link-test`,
        actorId: ACTOR1_ID,
        text: '[Click me](javascript:alert(1))',
        to: [],
        cc: []
      })

      const result = processStatusText(mockHost, localStatus)

      expect(result).not.toContain('javascript:')
      expect(result).toContain('>Click me</a>')
    })

    it('removes raw script tags after local markdown conversion', async () => {
      const localStatus = await database.createNote({
        id: `${ACTOR1_ID}/statuses/markdown-script-test`,
        url: `${ACTOR1_ID}/statuses/markdown-script-test`,
        actorId: ACTOR1_ID,
        text: 'Hello <script>alert("xss")</script>',
        to: [],
        cc: []
      })

      const result = processStatusText(mockHost, localStatus)

      expect(result).not.toContain('<script')
      expect(result).toContain('Hello')
    })

    it('processes actor status with markdown conversion', () => {
      const result = processStatusText(mockHost, noteStatus)

      expect(result).toBe('<p>This is Actor1 post</p>')
    })

    it('converts emojis to images when tags are present', async () => {
      const statusWithEmoji = await database.createNote({
        id: `${ACTOR1_ID}/statuses/emoji-test`,
        url: `${ACTOR1_ID}/statuses/emoji-test`,
        actorId: ACTOR1_ID,
        text: 'Status with :emoji:',
        to: [],
        cc: []
      })

      await database.createTag({
        statusId: statusWithEmoji.id,
        type: 'emoji',
        name: ':emoji:',
        value: 'https://test.host/emoji.png'
      })

      const statusWithTags = (await database.getStatus({
        statusId: statusWithEmoji.id,
        withReplies: false
      })) as Status

      const result = processStatusText(mockHost, statusWithTags)

      expect(result).toBe(
        '<p>Status with <img class="emoji" src="https://test.host/emoji.png" alt=":emoji:" /></p>'
      )
    })

    it('preserves emoji shortcodes when convertEmojis is false', async () => {
      const statusWithEmoji = await database.createNote({
        id: `${ACTOR1_ID}/statuses/emoji-preserve-test`,
        url: `${ACTOR1_ID}/statuses/emoji-preserve-test`,
        actorId: ACTOR1_ID,
        text: 'Status with :emoji:',
        to: [],
        cc: []
      })

      await database.createTag({
        statusId: statusWithEmoji.id,
        type: 'emoji',
        name: ':emoji:',
        value: 'https://test.host/emoji.png'
      })

      const statusWithTags = (await database.getStatus({
        statusId: statusWithEmoji.id,
        withReplies: false
      })) as Status

      const result = processStatusText(mockHost, statusWithTags, {
        convertEmojis: false
      })

      expect(result).toBe('<p>Status with :emoji:</p>')
      expect(result).not.toContain('<img')
    })

    it('sanitizes custom emoji image URLs after emoji injection', async () => {
      const statusWithEmoji = await database.createNote({
        id: `${ACTOR1_ID}/statuses/emoji-xss-test`,
        url: `${ACTOR1_ID}/statuses/emoji-xss-test`,
        actorId: ACTOR1_ID,
        text: 'Status with :emoji:',
        to: [],
        cc: []
      })

      await database.createTag({
        statusId: statusWithEmoji.id,
        type: 'emoji',
        name: ':emoji:',
        value: 'javascript:alert(1)'
      })

      const statusWithTags = (await database.getStatus({
        statusId: statusWithEmoji.id,
        withReplies: false
      })) as Status

      const result = processStatusText(mockHost, statusWithTags)

      expect(result).not.toContain('javascript:')
      expect(result).not.toContain('onerror')
    })

    it('strips untrusted emoji image markup before preserving generated emoji images', async () => {
      const statusWithEmoji = await database.createNote({
        id: `${EXTERNAL_ACTOR1}/statuses/emoji-image-spoof-test`,
        url: `${EXTERNAL_ACTOR1}/statuses/emoji-image-spoof-test`,
        actorId: EXTERNAL_ACTOR1,
        text: '<p>Before <img class="emoji" src="https://attacker.test/tracker.png" alt=":emoji:"> :emoji: After</p>',
        to: [],
        cc: []
      })

      await database.createTag({
        statusId: statusWithEmoji.id,
        type: 'emoji',
        name: ':emoji:',
        value: 'https://test.host/emoji.png'
      })

      const statusWithTags = (await database.getStatus({
        statusId: statusWithEmoji.id,
        withReplies: false
      })) as Status

      const result = processStatusText(mockHost, statusWithTags)

      expect(result).toBe(
        '<p>Before  <img class="emoji" src="https://test.host/emoji.png" alt=":emoji:" /> After</p>'
      )
      expect(result).not.toContain('https://attacker.test/tracker.png')
    })

    it('processes Announce status by using the original status text', () => {
      const result = processStatusText(mockHost, announceStatus)

      const actualStatus = getActualStatus(announceStatus)
      expect(actualStatus).not.toBe(announceStatus)

      const expectedResult = processStatusText(mockHost, actualStatus)
      expect(result).toBe(expectedResult)
    })

    it('preserves whitespace in the HTML output', async () => {
      const localStatusWithWhitespace = await database.createNote({
        id: `${ACTOR1_ID}/statuses/whitespace-test`,
        url: `${ACTOR1_ID}/statuses/whitespace-test`,
        actorId: ACTOR1_ID,
        text: '  Text with whitespace  ',
        to: [],
        cc: []
      })

      const result = processStatusText(mockHost, localStatusWithWhitespace)
      expect(result).toBe('<p>  Text with whitespace  </p>')
    })
  })
})
