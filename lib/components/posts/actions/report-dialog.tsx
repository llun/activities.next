'use client'

import { Loader2 } from 'lucide-react'
import { FC, RefObject, useState } from 'react'
import { flushSync } from 'react-dom'

import {
  type ReportCategory,
  createReport,
  getInstanceRules
} from '@/lib/client'
import {
  BlueskySignInAgainLink,
  useBlueskyModerationReach
} from '@/lib/components/bluesky/BlueskyModerationNote'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Label } from '@/lib/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/lib/components/ui/radio-group'
import { Textarea } from '@/lib/components/ui/textarea'
import type { Rule } from '@/lib/types/mastodon/rule'

const REPORT_CATEGORIES: { value: ReportCategory; label: string }[] = [
  { value: 'spam', label: "It's spam" },
  { value: 'violation', label: 'It violates server rules' },
  { value: 'legal', label: "It's illegal" },
  { value: 'other', label: "It's something else" }
]

const SUBMIT_ERROR = 'Failed to submit report. Please try again.'

type RulesState =
  { status: 'idle' | 'loading' | 'error' } | { status: 'loaded'; rules: Rule[] }

interface ReportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  targetActorId: string
  /** The post being reported; without it the report is about the account. */
  statusId?: string
  /** Names the account when no post is reported: "Report Maya". */
  actorName?: string
  /**
   * The reported account's own server, for an account on another server:
   * offers to send that server an anonymous copy (`forward`).
   */
  forwardDomain?: string
  /**
   * The signed-in actor: for a Bluesky account, offers to send the report to
   * Bluesky's moderators from the actor's linked account too.
   */
  viewerActorId?: string
  /**
   * Called once the report is sent, and the dialog closes: the caller
   * confirms it. Without it the dialog confirms it itself.
   */
  onReported?: (sent: { forwarded: boolean; toBluesky: boolean }) => void
  /** Where focus goes when it closes, for a dialog opened by a plain button. */
  returnFocusRef?: RefObject<HTMLElement | null>
}

// Reports a post or an account to this server's moderators. Picking "It
// violates server rules" lists the rules to cite (`rule_ids`).
export const ReportDialog: FC<ReportDialogProps> = ({
  open,
  onOpenChange,
  targetActorId,
  statusId,
  actorName,
  forwardDomain,
  viewerActorId,
  onReported,
  returnFocusRef
}) => {
  const subject = statusId ? 'post' : 'account'
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [category, setCategory] = useState<ReportCategory>('spam')
  const [comment, setComment] = useState('')
  const [ruleIds, setRuleIds] = useState<string[]>([])
  // The "pick a rule" check: field validation, its own state, shown under the
  // rules (never the request error beside Submit).
  const [rulesError, setRulesError] = useState<string | null>(null)
  const [forward, setForward] = useState(false)
  const { reach: blueskyReach } = useBlueskyModerationReach(
    targetActorId,
    viewerActorId,
    open
  )
  // Ticked by default: a report of a Bluesky account goes to Bluesky's
  // moderators too, unless unticked.
  const [toBluesky, setToBluesky] = useState(true)
  // Whether the copy went to the other server or Bluesky, once sent.
  const [sent, setSent] = useState<{
    forwarded: boolean
    toBluesky: boolean
  } | null>(null)
  // Loaded once, the first time "violates server rules" is picked.
  const [rules, setRules] = useState<RulesState>({ status: 'idle' })

  // Each opening starts on a blank form. Reset while rendering the opening,
  // not in an effect, so a reopened dialog never paints the last "Report
  // sent" view (whose autofocused Done would take focus and then vanish).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setError(null)
      setCategory('spam')
      setComment('')
      setRuleIds([])
      setRulesError(null)
      setForward(false)
      setToBluesky(true)
      setSent(null)
    }
  }

  const loadRules = async () => {
    setRules({ status: 'loading' })
    try {
      setRules({ status: 'loaded', rules: await getInstanceRules() })
    } catch {
      setRules({ status: 'error' })
    }
  }

  const rulesToPick =
    category === 'violation' && rules.status === 'loaded' ? rules.rules : []

  const onReport = async () => {
    if (rulesToPick.length > 0 && ruleIds.length === 0) {
      // Rendered before focus moves, so the checkbox is read with its error.
      flushSync(() => setRulesError(`Pick the rules this ${subject} breaks.`))
      document.getElementById(ruleCheckboxId(rulesToPick[0].id))?.focus()
      return
    }
    setSubmitting(true)
    setError(null)
    const forwarded = Boolean(forwardDomain) && forward
    const sentToBluesky = blueskyReach === 'sent' && toBluesky
    try {
      const success = await createReport({
        targetActorId,
        statusId,
        category,
        comment: comment.trim() || undefined,
        ...(rulesToPick.length > 0 ? { ruleIds } : {}),
        ...(forwarded ? { forward: true } : {}),
        ...(sentToBluesky ? { forwardToBluesky: true } : {})
      })
      if (!success) {
        setError(SUBMIT_ERROR)
        return
      }
      if (onReported) {
        onOpenChange(false)
        onReported({ forwarded, toBluesky: sentToBluesky })
        return
      }
      setSent({ forwarded, toBluesky: sentToBluesky })
    } catch {
      setError(SUBMIT_ERROR)
    } finally {
      setSubmitting(false)
    }
  }

  const toggleRule = (ruleId: string, checked: boolean) => {
    setRulesError(null)
    setRuleIds((current) =>
      checked ? [...current, ruleId] : current.filter((id) => id !== ruleId)
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          const element = returnFocusRef?.current
          if (!element?.isConnected) return
          event.preventDefault()
          element.focus()
        }}
      >
        {sent ? (
          <>
            <DialogHeader>
              <DialogTitle>Report sent</DialogTitle>
              <DialogDescription role="status">
                Thanks for letting us know. The moderators of your server will
                review it.
                {sent.forwarded && forwardDomain
                  ? ` An anonymous copy is on its way to ${forwardDomain}.`
                  : ''}
                {sent.toBluesky
                  ? ' A copy is on its way to Bluesky’s moderators.'
                  : ''}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter separated>
              <Button
                type="button"
                autoFocus
                onClick={() => onOpenChange(false)}
              >
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {statusId ? 'Report post' : `Report ${actorName ?? 'account'}`}
              </DialogTitle>
              <DialogDescription>
                Let the moderators know what&apos;s wrong with this {subject}.
                Your report is sent to the moderators of your server.
              </DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (!submitting) void onReport()
              }}
            >
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-2 text-sm font-medium">
                  Why are you reporting this {subject}?
                </legend>
                <RadioGroup
                  value={category}
                  onValueChange={(value) => {
                    setCategory(value as ReportCategory)
                    setError(null)
                    setRulesError(null)
                    if (value === 'violation' && rules.status === 'idle') {
                      void loadRules()
                    }
                  }}
                >
                  {REPORT_CATEGORIES.map((option) => (
                    <div key={option.value} className="flex items-center gap-2">
                      <RadioGroupItem
                        value={option.value}
                        id={`report-category-${option.value}`}
                      />
                      <Label
                        htmlFor={`report-category-${option.value}`}
                        className="text-sm font-normal"
                      >
                        {option.label}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </fieldset>
              {category === 'violation' ? (
                <RulePicker
                  rules={rules}
                  picked={ruleIds}
                  error={rulesError}
                  onToggle={toggleRule}
                  onRetry={() => void loadRules()}
                />
              ) : null}
              <FormRow
                stacked
                className="p-0"
                label="Additional comments"
                htmlFor="report-comment"
                hint="Optional."
              >
                {({ describedBy }) => (
                  <Textarea
                    id="report-comment"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    maxLength={1000}
                    rows={3}
                    aria-describedby={describedBy}
                  />
                )}
              </FormRow>
              {forwardDomain ? (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="report-forward"
                    className="mt-0.5"
                    checked={forward}
                    onChange={(e) => setForward(e.target.checked)}
                    aria-describedby="report-forward-hint"
                  />
                  <div className="flex flex-col gap-0.5">
                    <Label htmlFor="report-forward" className="font-normal">
                      Also send a copy to {forwardDomain}
                    </Label>
                    <p
                      id="report-forward-hint"
                      className="text-xs text-muted-foreground"
                    >
                      The account is on that server. The copy doesn’t name you.
                    </p>
                  </div>
                </div>
              ) : null}
              {blueskyReach === 'sent' ? (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="report-bluesky"
                    className="mt-0.5"
                    checked={toBluesky}
                    onChange={(e) => setToBluesky(e.target.checked)}
                    aria-describedby="report-bluesky-hint"
                  />
                  <div className="flex flex-col gap-0.5">
                    <Label htmlFor="report-bluesky" className="font-normal">
                      Also send to Bluesky moderation
                    </Label>
                    <p
                      id="report-bluesky-hint"
                      className="text-xs text-muted-foreground"
                    >
                      Bluesky’s moderators see the {subject}, your reason and
                      your Bluesky handle.
                    </p>
                  </div>
                </div>
              ) : blueskyReach === 'sign-in' ? (
                <p className="text-xs text-muted-foreground">
                  <BlueskySignInAgainLink /> to also send reports to Bluesky’s
                  moderators.
                </p>
              ) : null}
              {error ? <Alert title={error} /> : null}
              <DialogFooter separated>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={submitting}
                >
                  {submitting ? <Loader2 className="animate-spin" /> : null}
                  Submit report
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

const ruleCheckboxId = (ruleId: string) => `report-rule-${ruleId}`
const RULES_ERROR_ID = 'report-rules-error'

interface RulePickerProps {
  rules: RulesState
  picked: string[]
  /** The "pick a rule" message, under the group. */
  error: string | null
  onToggle: (ruleId: string, checked: boolean) => void
  onRetry: () => void
}

const RulePicker: FC<RulePickerProps> = ({
  rules,
  picked,
  error,
  onToggle,
  onRetry
}) => {
  if (rules.status === 'error') {
    return (
      <Alert
        tone="warning"
        title="Couldn’t load the server’s rules"
        onRetry={onRetry}
      >
        You can still send the report without naming a rule.
      </Alert>
    )
  }
  if (rules.status !== 'loaded') {
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Loading the server’s rules…
      </p>
    )
  }
  if (rules.rules.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        This server hasn’t listed any rules.
      </p>
    )
  }
  return (
    <fieldset
      className="flex flex-col gap-2"
      aria-describedby={error ? RULES_ERROR_ID : undefined}
    >
      <legend className="mb-2 text-sm font-medium">Which rules?</legend>
      {rules.rules.map((rule) => {
        const id = ruleCheckboxId(rule.id)
        const hintId = rule.hint ? `${id}-hint` : undefined
        const describedBy =
          [hintId, error ? RULES_ERROR_ID : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        return (
          <div key={rule.id} className="flex items-start gap-2">
            <Checkbox
              id={id}
              className="mt-0.5"
              checked={picked.includes(rule.id)}
              onChange={(e) => onToggle(rule.id, e.target.checked)}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label htmlFor={id} className="font-normal break-words">
                {rule.text}
              </Label>
              {rule.hint ? (
                <p
                  id={hintId}
                  className="text-xs break-words text-muted-foreground"
                >
                  {rule.hint}
                </p>
              ) : null}
            </div>
          </div>
        )
      })}
      {error ? (
        <p
          id={RULES_ERROR_ID}
          role="alert"
          className="text-xs text-destructive-text"
        >
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}
