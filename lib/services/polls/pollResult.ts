// How an ended poll came out, in one sentence: "Flapjack won with 58% of 31
// votes." Shared by the notification row and the `poll` email, and pure (no
// imports) so the client component can use it.

export interface PollResultInput {
  choices: { title: string; totalVotes: number }[]
  pollType?: 'oneOf' | 'anyOf'
  // Distinct voters; a multiple-choice poll's percentages are of these, as
  // Mastodon shows them.
  votersCount?: number
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

const joinTitles = (titles: string[]) =>
  titles.length <= 2
    ? titles.join(' and ')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`

export const getPollResultSummary = ({
  choices,
  pollType = 'oneOf',
  votersCount
}: PollResultInput): string => {
  const votes = choices.reduce((sum, choice) => sum + choice.totalVotes, 0)
  if (choices.length === 0 || votes === 0) return 'No one voted.'

  const multiple = pollType === 'anyOf'
  const denominator =
    multiple && votersCount && votersCount > 0 ? votersCount : votes
  const top = Math.max(...choices.map((choice) => choice.totalVotes))
  const winners = choices
    .filter((choice) => choice.totalVotes === top)
    .map((choice) => choice.title)
  const percent = Math.round((top / denominator) * 100)
  const of = multiple
    ? plural(denominator, 'voter', 'voters')
    : plural(denominator, 'vote', 'votes')

  return winners.length === 1
    ? `${winners[0]} won with ${percent}% of ${of}.`
    : `${joinTitles(winners)} tied with ${percent}% each of ${of}.`
}
