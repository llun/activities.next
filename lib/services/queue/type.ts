import type { Database } from '@/lib/database/types'

export interface JobMessage {
  id: string
  name: string
  data: unknown
  verifiedSenderActorId?: string
  // The domain of the local profile this work is done for, or the paid domain
  // whose inbox it arrived at. The job passes it to getFederationSigningActor,
  // so a paid domain's requests are signed there; absent means the primary's
  // signer.
  signingDomain?: string
  // Optional publish delay in seconds. QStash honors this natively; the
  // in-process NoQueue has no scheduler and DROPS any message with a positive
  // delaySeconds, so delayed jobs (e.g. scheduled statuses) only fire under a
  // real queue like QStash.
  delaySeconds?: number
  // Internal, in-process only (never published to the queue): set when
  // createNoteJob is invoked recursively to store a note it fetched as a quote
  // target. It bounds inbound quote resolution to a single hop, so an
  // attacker-controlled chain of quoting notes cannot drive unbounded recursive
  // fetches. See createNoteJob's quote-resolution block.
  skipQuoteResolution?: boolean
}

export interface Queue {
  // True when `publish` runs the job handler in-process and synchronously
  // (NoQueue), so awaiting `publish` blocks the caller until the job finishes.
  // False for real brokers (e.g. QStash) where `publish` only enqueues and the
  // job runs out of band. Callers that await `publish` during a request can use
  // this to keep the inline work small.
  readonly runsInline: boolean
  // True when a message with a positive `delaySeconds` is dropped rather than
  // run later (NoQueue), so a caller that relies on a delayed job (scheduling a
  // status) can refuse up front instead of storing work that never fires.
  readonly dropsDelayedJobs: boolean
  publish(message: JobMessage): Promise<void>
  handle(message: JobMessage): Promise<void>
}

export type JobHandle = (
  database: Database,
  message: JobMessage
) => Promise<void>
