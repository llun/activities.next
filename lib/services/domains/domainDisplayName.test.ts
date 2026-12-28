import { getDomainOwnName, getDomainShortName } from './domainDisplayName'

describe('getDomainOwnName', () => {
  it.each([
    ['Field Notes', 'Field Notes'],
    [' llun.social ', 'llun.social'],
    ['Activities.next', null],
    ['Activities', null],
    ['  ', null]
  ])('reads %j as %j', (name, expected) => {
    expect(getDomainOwnName({ name })).toBe(expected)
  })

  it("is null while the domain's settings cannot be read", () => {
    expect(
      getDomainOwnName({ name: 'Field Notes', isUnresolved: true })
    ).toBeNull()
  })
})

describe('getDomainShortName', () => {
  it.each([
    ['a long name at its dot', 'Activities.next', 'Activities'],
    ['a name of 12 characters or fewer in full', 'llun.social', 'llun.social'],
    ['a name of exactly 12 characters in full', 'Run Club Ams', 'Run Club Ams'],
    ['the longest prefix that fits', 'My Run Club Amsterdam', 'My Run Club'],
    ['a prefix of exactly 12 characters', 'Photographer Anna', 'Photographer'],
    ['no trailing separator', 'Photography · Runs', 'Photography'],
    ['no trailing punctuation', 'Birds, | Amsterdam', 'Birds'],
    [
      'a long name with no break in full',
      'Photographydiary',
      'Photographydiary'
    ],
    [
      'a break past 12 characters in full',
      'Photographers.club',
      'Photographers.club'
    ],
    [
      'a very short first word in full',
      'My Photographydiary',
      'My Photographydiary'
    ],
    ['a first word of 4 characters', 'Runs Photographydiary', 'Runs'],
    [
      'a short word left by its punctuation in full',
      'Hi!! Photographydiary',
      'Hi!! Photographydiary'
    ],
    // 12 code points, 24 UTF-16 units.
    ['emoji as one character each', '🐦'.repeat(12), '🐦'.repeat(12)],
    [
      'a name with emoji at its space',
      '🐦🐦🐦🐦🐦🐦🐦 Amsterdam',
      '🐦🐦🐦🐦🐦🐦🐦'
    ],
    ['a name without its outer spaces', '  Activities.next  ', 'Activities']
  ])('gives %s', (_, name, expected) => {
    expect(
      getDomainShortName({ name, shortName: '', domain: 'run.example' })
    ).toBe(expected)
  })

  it.each([
    ['activities.llun.dev', 'activities'],
    ['run.example', 'run.example']
  ])('falls back to the domain %s for an empty name', (domain, expected) => {
    expect(getDomainShortName({ name: ' ', shortName: '', domain })).toBe(
      expected
    )
  })

  it('uses the short name as it is, even over 12 characters', () => {
    expect(
      getDomainShortName({
        name: 'Activities.next',
        shortName: 'Llun and birds!',
        domain: 'llun.social'
      })
    ).toBe('Llun and birds!')
  })
})
