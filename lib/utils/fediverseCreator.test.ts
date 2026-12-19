import {
  formatFediverseCreator,
  parseFediverseCreator
} from '@/lib/utils/fediverseCreator'

describe('parseFediverseCreator', () => {
  it.each([
    {
      value: '@llun@llun.social',
      expected: { username: 'llun', domain: 'llun.social' }
    },
    {
      value: 'llun@llun.social',
      expected: { username: 'llun', domain: 'llun.social' }
    },
    {
      value: '  @Ada_L@Example.COM ',
      expected: { username: 'Ada_L', domain: 'example.com' }
    },
    {
      value: '@first.last@blog.example.co.uk',
      expected: { username: 'first.last', domain: 'blog.example.co.uk' }
    },
    {
      value: '@ada@bücher.example',
      expected: { username: 'ada', domain: 'xn--bcher-kva.example' }
    }
  ])('reads $value', ({ value, expected }) => {
    expect(parseFediverseCreator(value)).toEqual(expected)
  })

  it.each([
    null,
    undefined,
    '',
    '@',
    'llun',
    '@llun',
    '@llun@',
    '@@llun.social',
    '@llun@llun.social@evil.example',
    '@ll un@llun.social',
    '@llun@llun.social/path',
    '@llun@llun.social:8443',
    '@llun@localhost',
    '@llun@127.0.0.1',
    '@llun@[::1]',
    '@llun@llun.social?x=1',
    '@llun@-bad.example',
    '@llun@llun..social',
    '<script>@llun.social',
    'https://llun.social/@llun'
  ])('refuses %j', (value) => {
    expect(parseFediverseCreator(value)).toBeNull()
  })
})

describe('formatFediverseCreator', () => {
  it('formats a handle without the leading @', () => {
    expect(
      formatFediverseCreator({ username: 'llun', domain: 'llun.social' })
    ).toBe('llun@llun.social')
  })
})
