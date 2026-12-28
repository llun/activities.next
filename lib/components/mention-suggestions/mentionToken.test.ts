import {
  findMentionToken,
  getMentionHandle,
  matchesMention
} from './mentionToken'

// `|` is the caret.
const tokenAt = (text: string) => {
  const [before, after] = text.split('|')
  return findMentionToken(before + after, before.length)
}

describe('findMentionToken', () => {
  it.each([
    ['@al|', 'al', 0],
    ['Hi @al|', 'al', 3],
    ['Hi\n@al|', 'al', 3],
    ['(@al|)', 'al', 1],
    ['@al| and more', 'al', 0],
    // Names with a hyphen, a dot or an underscore, and whole handles.
    ['@night-owl_9.x|', 'night-owl_9.x', 0],
    ['@owl@night-|', 'owl@night-', 0],
    [
      '@owl@social.example-host.test:3000|',
      'owl@social.example-host.test:3000',
      0
    ],
    // Any script, straight after a word of one written without spaces.
    ['@สมชาย|', 'สมชาย', 0],
    ['สวัสดี@owl|', 'owl', 6],
    ['@é|', 'é', 0]
  ])('reads %s', (text, query, start) => {
    expect(tokenAt(text)).toEqual({ query, start, end: text.indexOf('|') })
  })

  it.each([
    ['an email address', 'mail owl@exam|'],
    ['an email address after a dot', 'a.b@exam|'],
    ['a link', 'https://social.test/@ow|'],
    ['a link without a scheme', 'www.social.test/@ow|'],
    ['nothing after the @', 'Hi @|'],
    ['a space after the name', '@owl |'],
    ['the caret inside a written name', '@ow|ner'],
    ['no @', 'owl|']
  ])('ignores %s', (_, text) => {
    expect(tokenAt(text)).toBeNull()
  })
})

describe('getMentionHandle', () => {
  it('is the full handle for somebody on another server', () => {
    expect(
      getMentionHandle({ acct: 'owl@far.test' }, 'here.test', 'here.test')
    ).toBe('owl@far.test')
  })

  it('leaves the host off only when the author is from the same one', () => {
    expect(getMentionHandle({ acct: 'owl' }, 'here.test', 'HERE.test')).toBe(
      'owl'
    )
    expect(getMentionHandle({ acct: 'owl' }, 'other.test', 'here.test')).toBe(
      'owl@here.test'
    )
  })
})

describe('matchesMention', () => {
  const account = {
    acct: 'night-owl',
    username: 'night-owl',
    display_name: 'Zoë Example'
  }

  it.each(['night', 'OWL', 'zoe', 'Zoë', 'night-owl@here', 'example'])(
    'finds a name or handle by %s',
    (query) => {
      expect(matchesMention(account, query, 'here.test')).toBe(true)
    }
  )

  it('leaves out somebody found by another field, such as their bio', () => {
    expect(matchesMention(account, 'birds', 'here.test')).toBe(false)
  })
})
