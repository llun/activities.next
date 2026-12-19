import { getPollResultSummary } from './pollResult'

const choice = (title: string, totalVotes: number) => ({ title, totalVotes })

describe('getPollResultSummary', () => {
  it('names the winner with its share of the votes', () => {
    expect(
      getPollResultSummary({
        choices: [choice('Flapjack', 18), choice('Banana', 13)]
      })
    ).toBe('Flapjack won with 58% of 31 votes.')
  })

  it('names every option in a tie', () => {
    expect(
      getPollResultSummary({
        choices: [choice('Tea', 2), choice('Coffee', 2), choice('Water', 0)]
      })
    ).toBe('Tea and Coffee tied with 50% each of 4 votes.')
    expect(
      getPollResultSummary({
        choices: [choice('A', 1), choice('B', 1), choice('C', 1)]
      })
    ).toBe('A, B and C tied with 33% each of 3 votes.')
  })

  it('counts a multiple-choice poll by voters, as Mastodon shows it', () => {
    expect(
      getPollResultSummary({
        choices: [choice('Gravel', 3), choice('Road', 1)],
        pollType: 'anyOf',
        votersCount: 4
      })
    ).toBe('Gravel won with 75% of 4 voters.')
  })

  it('says so when no one voted, and uses the singular for one vote', () => {
    expect(getPollResultSummary({ choices: [choice('A', 0)] })).toBe(
      'No one voted.'
    )
    expect(getPollResultSummary({ choices: [] })).toBe('No one voted.')
    expect(
      getPollResultSummary({ choices: [choice('A', 1), choice('B', 0)] })
    ).toBe('A won with 100% of 1 vote.')
  })
})
