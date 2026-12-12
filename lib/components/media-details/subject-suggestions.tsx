'use client'

import { Check, MapPin, Search, Sparkles, TriangleAlert, X } from 'lucide-react'
import { FC } from 'react'

import type { SubjectSuggestionsEntity } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import {
  countryNameOf,
  monthNameOf
} from '@/lib/services/gallery/subjects/subjectContext'
import { cn } from '@/lib/utils'

import {
  MediaDetailsDraft,
  PickedSubject,
  isSubjectPicked
} from './mediaDetailsDraft'
import {
  candidateToPicked,
  getSubjectChoices,
  groupToPicked,
  toPercent
} from './subjectChoices'

interface Props {
  suggestions: SubjectSuggestionsEntity | null
  /** The author's confidence floor, in percent. */
  threshold: number
  draft: MediaDetailsDraft
  /** Whether the server can suggest at all (a model is set up and on). */
  canSuggest: boolean
  /** A suggestion request is running. */
  suggesting: boolean
  error: string | null
  /** Whether GBIF search is on; the "Search subjects" control needs it. */
  canSearch: boolean
  /**
   * Show the draft's subject as a selected chip when no suggestion chip is
   * it. On while the manual fields are collapsed: without it a subject picked
   * from the search, typed earlier or saved before has no visible trace.
   */
  showChosen?: boolean
  onPick: (picked: PickedSubject) => void
  /** Clears the draft's subject (the chosen chip's ×). */
  onClear?: () => void
  onSuggest: () => void
  onSearch: () => void
}

/** "Zosterops japonicus · Animalia › Aves › …" under the chosen subject. */
export const TaxonPathLine: FC<{
  scientificName: string
  path: string[]
}> = ({ scientificName, path }) => {
  if (!scientificName && path.length === 0) return null
  return (
    <p className="text-xs text-muted-foreground">
      {scientificName ? <i>{scientificName}</i> : null}
      {scientificName && path.length > 0 ? ' · ' : null}
      {path.join(' › ')}
    </p>
  )
}

/** "for Japan in May", "for Japan", "in May", or null with neither. */
const contextCaption = (
  context: SubjectSuggestionsEntity['context']
): string | null => {
  const country = context?.countryCode
    ? countryNameOf(context.countryCode)
    : null
  const month = context?.month ? monthNameOf(context.month) : null
  const parts = [
    country ? `for ${country}` : null,
    month ? `in ${month}` : null
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : null
}

const chipClass = (selected: boolean, dashed = false) =>
  cn(
    'inline-flex min-h-9 items-center gap-2 rounded-sm border px-3 font-mono text-sm tabular-nums outline-none',
    'focus-visible:ring-[3px] focus-visible:ring-ring/50',
    dashed && 'border-dashed',
    selected
      ? 'border-primary bg-primary/5 font-semibold'
      : 'bg-background hover:bg-accent/50'
  )

export const SubjectSuggestions: FC<Props> = ({
  suggestions,
  threshold,
  draft,
  canSuggest,
  suggesting,
  error,
  canSearch,
  showChosen = false,
  onPick,
  onClear,
  onSuggest,
  onSearch
}) => {
  const choices = getSubjectChoices(suggestions, threshold)
  const contextText = contextCaption(suggestions?.context)
  const hasChips = choices.species.length > 0 || choices.group !== null
  const groupPick = choices.group
    ? groupToPicked(choices.group.label, choices.group.category)
    : null
  const chosenName = draft.subjectName.trim()
  const chosenScientific = draft.subjectScientificName.trim()
  const chipIsChosen =
    choices.species.some((candidate) =>
      isSubjectPicked(draft, candidateToPicked(candidate))
    ) ||
    (groupPick !== null && isSubjectPicked(draft, groupPick))
  const showChosenChip =
    showChosen && Boolean(chosenName || chosenScientific) && !chipIsChosen
  // A chip is a toggle (it has `aria-pressed`): pressing the chosen one again
  // un-picks it, so a suggestion can be cleared with "Edit manually" closed.
  const toggle = (picked: PickedSubject, selected: boolean) =>
    selected && onClear ? onClear() : onPick(picked)

  return (
    <div className="space-y-3">
      {showChosenChip ? (
        <div
          role="group"
          aria-label="Chosen subject"
          className="flex flex-wrap gap-2"
        >
          <span className={cn(chipClass(true), 'pr-1')}>
            <Check aria-hidden="true" className="size-3.5 text-primary-text" />
            <span>
              {chosenName || <i>{chosenScientific}</i>}
              {chosenName && chosenScientific ? (
                <>
                  {' '}
                  <i className="font-normal text-muted-foreground">
                    {chosenScientific}
                  </i>
                </>
              ) : null}
            </span>
            {onClear ? (
              <button
                type="button"
                aria-label={`Clear subject ${chosenName || chosenScientific}`}
                onClick={onClear}
                className="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            ) : null}
          </span>
        </div>
      ) : null}

      {suggestions ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Sparkles
            aria-hidden="true"
            className="size-3.5 shrink-0 text-success-text"
          />
          <span>
            Suggested by {suggestions.model}
            {suggestions.checkedAgainst === 'gbif'
              ? ' · checked against GBIF'
              : ''}
          </span>
          {contextText ? (
            <>
              <span aria-hidden="true">·</span>
              <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{contextText}</span>
            </>
          ) : null}
        </p>
      ) : null}

      {suggesting ? (
        <div role="status" className="flex flex-wrap gap-2">
          <span className="sr-only">Reading details</span>
          <SkeletonBar className="h-8 w-28 rounded-sm" />
          <SkeletonBar className="h-8 w-20 rounded-sm" />
          <SkeletonBar className="h-8 w-32 rounded-sm" />
        </div>
      ) : null}

      {hasChips ? (
        <div
          role="group"
          aria-label="Suggested subjects"
          className="flex flex-wrap gap-2"
        >
          {choices.species.map((candidate) => {
            const picked = candidateToPicked(candidate)
            const selected = isSubjectPicked(draft, picked)
            return (
              <button
                key={`${candidate.name}-${candidate.taxonKey ?? ''}`}
                type="button"
                aria-pressed={selected}
                onClick={() => toggle(picked, selected)}
                className={chipClass(selected)}
              >
                {selected ? (
                  <Check
                    aria-hidden="true"
                    className="size-3.5 text-primary-text"
                  />
                ) : null}
                {candidate.name}{' '}
                <span
                  className={cn(
                    'font-medium',
                    selected ? 'text-success-text' : 'text-muted-foreground'
                  )}
                >
                  {toPercent(candidate.confidence)}%
                </span>
                {candidate.recordedInCountry === false ? (
                  <>
                    {' '}
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-warning-text">
                      <TriangleAlert aria-hidden="true" className="size-3.5" />
                      rare here
                    </span>
                  </>
                ) : null}
              </button>
            )
          })}
          {choices.group && groupPick ? (
            <button
              type="button"
              aria-pressed={isSubjectPicked(draft, groupPick)}
              onClick={() =>
                toggle(groupPick, isSubjectPicked(draft, groupPick))
              }
              className={chipClass(isSubjectPicked(draft, groupPick), true)}
            >
              {choices.group.named
                ? `Just “${choices.group.label}”`
                : `${choices.group.label}?`}
            </button>
          ) : null}
        </div>
      ) : null}

      {canSuggest && !suggestions && !suggesting ? (
        <Button type="button" variant="outline" size="sm" onClick={onSuggest}>
          <Sparkles />
          Suggest subjects
        </Button>
      ) : null}

      {error ? <Alert title={error} /> : null}

      {canSearch ? (
        <button
          type="button"
          onClick={onSearch}
          className="flex h-(--control-h) w-full items-center gap-2 rounded-md border border-input bg-background px-3 shadow-[inset_0_1px_0_hsl(0_0%_0%/0.04)] text-left text-sm text-muted-foreground outline-none hover:bg-accent/50 dark:bg-input-surface/30 dark:hover:bg-accent/50 focus-visible:outline-none focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText]"
        >
          <Search aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">
            Search subjects, like “sunset” or “Ficus”
          </span>
        </button>
      ) : null}
    </div>
  )
}
