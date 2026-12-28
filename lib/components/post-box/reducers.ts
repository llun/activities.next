import { Reducer } from 'react'

import {
  DEFAULT_DURATION,
  Duration
} from '@/lib/services/statuses/pollDurations'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import type { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import { MastodonVisibility } from '@/lib/utils/getVisibility'
import { VISIBILITY_ORDER } from '@/lib/utils/visibilityText'

import { Choice } from './poll-choices'

export interface StatusExtension {
  attachments: PostBoxAttachment[]
  contentWarning: string
  contentWarningVisible: boolean
  poll: {
    showing: boolean
    choices: Choice[]
    durationInSeconds: Duration
    pollType: 'oneOf' | 'anyOf'
  }
  // Who will see the post. Unset only while the author's Posting privacy is
  // not known here (still loading, or its request failed): the post is then sent
  // without one and the server applies it. Read it with `getPostVisibility`.
  visibility?: MastodonVisibility
  // Who may quote the post being composed (Mastodon 4.5 quote_approval_policy).
  // Unset like `visibility`, and left to the server in the same way.
  quoteApprovalPolicy?: QuoteApprovalPolicy
  fitnessFile?: {
    file: File
    uploading: boolean
    uploadedId?: string
  }
  // "Also post to Bluesky" as the author set it for this post; unset follows
  // the linked account's default.
  blueskyCrosspost?: boolean
  // The post's declared language and "Sensitive media" as the author set them
  // for this post (or as the edited post has them); unset follows the
  // author's Settings defaults, which the server applies when omitted.
  language?: string
  sensitive?: boolean
}

type OpeningChoices = Pick<
  StatusExtension,
  'visibility' | 'quoteApprovalPolicy'
>

// What the next post opens with; a choice left out is not known yet.
export const resetExtension = (opening: OpeningChoices = {}) => ({
  type: 'resetExtension' as const,
  opening
})
type ActionReset = ReturnType<typeof resetExtension>

// Replaces the whole state: a reopened draft arrives as one piece.
export const loadExtension = (extension: StatusExtension) => ({
  type: 'loadExtension' as const,
  extension
})
type ActionLoadExtension = ReturnType<typeof loadExtension>

export const setAttachments = (attachments: PostBoxAttachment[]) => ({
  type: 'setAttachments' as const,
  attachments
})
type ActionSetAttachments = ReturnType<typeof setAttachments>

export const setPollVisibility = (visible: boolean) => ({
  type: 'setPollVisibility' as const,
  visible
})
type ActionSetPollVisibility = ReturnType<typeof setPollVisibility>

export const setContentWarning = (contentWarning: string) => ({
  type: 'setContentWarning' as const,
  contentWarning
})
type ActionSetContentWarning = ReturnType<typeof setContentWarning>

export const setContentWarningVisibility = (visible: boolean) => ({
  type: 'setContentWarningVisibility' as const,
  visible
})
type ActionSetContentWarningVisibility = ReturnType<
  typeof setContentWarningVisibility
>

export const addPollChoice = (maxOptions: number) => ({
  type: 'addPollChoice' as const,
  maxOptions
})
type ActionAddPollChoice = ReturnType<typeof addPollChoice>

export const removePollChoice = (index: number) => ({
  type: 'removePollChoice' as const,
  index
})
type ActionRemovePollChoice = ReturnType<typeof removePollChoice>

export const addAttachment = (
  attachment: PostBoxAttachment,
  maxAttachments: number
) => ({
  type: 'addAttachment' as const,
  attachment,
  maxAttachments
})
type ActionAddAttachment = ReturnType<typeof addAttachment>

export const updateAttachment = (
  id: string,
  attachment: PostBoxAttachment
) => ({
  type: 'updateAttachment' as const,
  id,
  attachment
})
type ActionUpdateAttachment = ReturnType<typeof updateAttachment>

export const removeAttachment = (id: string) => ({
  type: 'removeAttachment' as const,
  id
})
type ActionRemoveAttachment = ReturnType<typeof removeAttachment>

export const setPollDurationInSeconds = (seconds: Duration) => ({
  type: 'setPollDurationInSeconds' as const,
  seconds
})
type ActionSetPollDurationInSeconds = ReturnType<
  typeof setPollDurationInSeconds
>

export const setPollType = (pollType: 'oneOf' | 'anyOf') => ({
  type: 'setPollType' as const,
  pollType
})
type ActionSetPollType = ReturnType<typeof setPollType>

export const setVisibility = (visibility: MastodonVisibility) => ({
  type: 'setVisibility' as const,
  visibility
})
type ActionSetVisibility = ReturnType<typeof setVisibility>

// What `followDefaults` worked out.
export const setAudience = (audience: OpeningChoices) => ({
  type: 'setAudience' as const,
  audience
})
type ActionSetAudience = ReturnType<typeof setAudience>

export const setQuoteApprovalPolicy = (
  quoteApprovalPolicy: QuoteApprovalPolicy
) => ({
  type: 'setQuoteApprovalPolicy' as const,
  quoteApprovalPolicy
})
type ActionSetQuoteApprovalPolicy = ReturnType<typeof setQuoteApprovalPolicy>

export const setBlueskyCrosspost = (blueskyCrosspost: boolean) => ({
  type: 'setBlueskyCrosspost' as const,
  blueskyCrosspost
})
type ActionSetBlueskyCrosspost = ReturnType<typeof setBlueskyCrosspost>

// `undefined` goes back to the Settings default.
export const setLanguage = (language: string | undefined) => ({
  type: 'setLanguage' as const,
  language
})
type ActionSetLanguage = ReturnType<typeof setLanguage>

export const setSensitive = (sensitive: boolean) => ({
  type: 'setSensitive' as const,
  sensitive
})
type ActionSetSensitive = ReturnType<typeof setSensitive>

export const setFitnessFile = (file: File) => ({
  type: 'setFitnessFile' as const,
  file
})
type ActionSetFitnessFile = ReturnType<typeof setFitnessFile>

export const setFitnessFileUploading = (uploading: boolean) => ({
  type: 'setFitnessFileUploading' as const,
  uploading
})
type ActionSetFitnessFileUploading = ReturnType<typeof setFitnessFileUploading>

export const setFitnessFileUploaded = (uploadedId: string) => ({
  type: 'setFitnessFileUploaded' as const,
  uploadedId
})
type ActionSetFitnessFileUploaded = ReturnType<typeof setFitnessFileUploaded>

export const removeFitnessFile = () => ({
  type: 'removeFitnessFile' as const
})
type ActionRemoveFitnessFile = ReturnType<typeof removeFitnessFile>

type Actions =
  | ActionReset
  | ActionLoadExtension
  | ActionSetAttachments
  | ActionSetPollVisibility
  | ActionSetContentWarning
  | ActionSetContentWarningVisibility
  | ActionAddPollChoice
  | ActionRemovePollChoice
  | ActionSetPollDurationInSeconds
  | ActionSetPollType
  | ActionAddAttachment
  | ActionUpdateAttachment
  | ActionRemoveAttachment
  | ActionSetVisibility
  | ActionSetAudience
  | ActionSetQuoteApprovalPolicy
  | ActionSetBlueskyCrosspost
  | ActionSetLanguage
  | ActionSetSensitive
  | ActionSetFitnessFile
  | ActionSetFitnessFileUploading
  | ActionSetFitnessFileUploaded
  | ActionRemoveFitnessFile

// Monotonic, so two choices can never share a React key. `Math.round(Math.random()
// * 1000)` collided roughly one pair in a thousand, which reconciled two
// uncontrolled inputs onto one node and silently dropped an option — and the
// default pair is now minted on every reset rather than once per module load.
let nextChoiceKey = 0
const key = () => {
  nextChoiceKey += 1
  return nextChoiceKey
}

// Fresh objects every time. The poll editor's choice inputs are uncontrolled
// and write straight into the Choice objects (`choice.text = …`), so sharing one
// module-level array would carry the previous draft's options into the next
// poll — and, because the module is shared, into every other composer on the
// page.
export const createDefaultChoices = (): Choice[] => [
  { key: key(), text: '' },
  { key: key(), text: '' }
]

export const createChoices = (texts: string[]): Choice[] =>
  texts.map((text) => ({ key: key(), text }))

export const createDefaultState = (): StatusExtension => ({
  attachments: [],
  contentWarning: '',
  contentWarningVisible: false,
  poll: {
    showing: false,
    choices: createDefaultChoices(),
    durationInSeconds: DEFAULT_DURATION,
    pollType: 'oneOf'
  }
})

// A workout is for followers at most, so attaching one never widens Direct.
const getFitnessVisibility = (visibility: MastodonVisibility) =>
  visibility === 'direct' ? 'direct' : 'private'

/**
 * Who will see the post, as the composer shows it, sends it and keeps it in a
 * draft. Undefined means the author's Posting privacy, which only the server
 * knows then.
 */
export const getPostVisibility = ({
  visibility,
  fitnessFile
}: Pick<StatusExtension, 'visibility' | 'fitnessFile'>):
  MastodonVisibility | undefined =>
  visibility ?? (fitnessFile ? 'private' : undefined)

const QUOTE_POLICY_ORDER: QuoteApprovalPolicy[] = [
  'public',
  'followers',
  'nobody'
]

const followDefault = <T>(
  widestFirst: T[],
  current: T | undefined,
  next: T | undefined,
  mayWiden: boolean
) =>
  current === undefined ||
  mayWiden ||
  (next !== undefined &&
    widestFirst.indexOf(next) > widestFirst.indexOf(current))
    ? next
    : current

/**
 * The audience of a post nobody has picked one for, after the author's defaults
 * changed: an unset choice takes its default, any other only a narrower one. An
 * empty composer (`isEmpty`) also follows a wider or an unknown default. A
 * workout keeps the post for followers at most, also once it is removed
 * (`hadWorkout`): only the author widens it then.
 */
export const followDefaults = (
  state: StatusExtension,
  defaults: OpeningChoices,
  { isEmpty, hadWorkout }: { isEmpty: boolean; hadWorkout: boolean }
): OpeningChoices => ({
  visibility: followDefault(
    VISIBILITY_ORDER,
    state.visibility,
    defaults.visibility && state.fitnessFile
      ? getFitnessVisibility(defaults.visibility)
      : defaults.visibility,
    isEmpty && !hadWorkout
  ),
  quoteApprovalPolicy: followDefault(
    QUOTE_POLICY_ORDER,
    state.quoteApprovalPolicy,
    defaults.quoteApprovalPolicy,
    isEmpty
  )
})

export const statusExtensionReducer: Reducer<StatusExtension, Actions> = (
  state,
  action
) => {
  switch (action.type) {
    case 'resetExtension': {
      state.attachments.forEach((attachment) => {
        if (attachment.url.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.url)
        }
        if (attachment.posterUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.posterUrl)
        }
      })
      // Reset everything after posting, to what the next post opens with.
      // A fresh state, so the next poll starts from empty choice objects.
      return { ...createDefaultState(), ...action.opening }
    }
    case 'loadExtension': {
      return action.extension
    }
    case 'setAttachments': {
      const hasAttachments = action.attachments.length > 0
      // A workout file and media may sit in one post: the create route accepts
      // `fitness_file_id` alongside `MAX_STORED_MEDIA_ATTACHMENTS - 1` photos,
      // because the route map the fitness job adds takes the last slot.
      return {
        ...state,
        attachments: action.attachments,
        poll: hasAttachments
          ? {
              ...createDefaultState().poll
            }
          : state.poll
      }
    }
    case 'setPollVisibility': {
      // Either direction drops the attachments below, so release their
      // previews both when a poll replaces them and when it is removed.
      state.attachments.forEach((attachment) => {
        if (attachment.url.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.url)
        }
        if (attachment.posterUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.posterUrl)
        }
      })
      const duration = state.attachments.length
        ? DEFAULT_DURATION
        : state.poll.durationInSeconds
      // Preserve visibility when toggling poll mode
      return {
        ...state,
        attachments: [],
        visibility: getPostVisibility(state),
        fitnessFile: action.visible ? undefined : state.fitnessFile,
        poll: {
          ...state.poll,
          showing: action.visible,
          durationInSeconds: duration
        }
      }
    }
    case 'setContentWarning': {
      return {
        ...state,
        contentWarning: action.contentWarning,
        contentWarningVisible:
          state.contentWarningVisible || action.contentWarning.length > 0
      }
    }
    case 'setContentWarningVisibility': {
      return {
        ...state,
        contentWarningVisible: action.visible
      }
    }
    case 'addPollChoice': {
      // Bounded by the instance's resolved polls.maxOptions, so the composer
      // can never build a poll the create endpoint will reject.
      if (state.poll.choices.length >= action.maxOptions) return state
      return {
        ...state,
        poll: {
          ...state.poll,
          choices: [...state.poll.choices, { key: key(), text: '' }]
        }
      }
    }
    case 'removePollChoice': {
      if (state.poll.choices.length < 3) return state
      const index = action.index
      const choices = state.poll.choices
      return {
        ...state,
        poll: {
          ...state.poll,
          choices: [...choices.slice(0, index), ...choices.slice(index + 1)]
        }
      }
    }
    case 'setPollDurationInSeconds': {
      return {
        ...state,
        poll: {
          ...state.poll,
          durationInSeconds: action.seconds
        }
      }
    }
    case 'setPollType': {
      return {
        ...state,
        poll: {
          ...state.poll,
          pollType: action.pollType
        }
      }
    }
    case 'addAttachment': {
      // Bounded by the instance's resolved posts.maxMediaAttachments — the same
      // value the instance entity advertises — so the composer can never build
      // a status with more attachments than the instance accepts.
      if (state.attachments.length >= action.maxAttachments) return state
      return {
        ...state,
        attachments: [...state.attachments, action.attachment],
        poll: {
          ...createDefaultState().poll
        }
      }
    }
    case 'updateAttachment': {
      const index = state.attachments.findIndex((item) => item.id === action.id)
      if (index === -1) return state
      return {
        ...state,
        attachments: [
          ...state.attachments.slice(0, index),
          action.attachment,
          ...state.attachments.slice(index + 1)
        ]
      }
    }
    case 'removeAttachment': {
      const index = state.attachments.findIndex((item) => item.id === action.id)
      if (index === -1) return state
      const attachment = state.attachments[index]
      if (attachment.url.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.url)
      }
      if (attachment.posterUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.posterUrl)
      }
      return {
        ...state,
        attachments: [
          ...state.attachments.slice(0, index),
          ...state.attachments.slice(index + 1)
        ]
      }
    }
    case 'setVisibility': {
      return {
        ...state,
        visibility: action.visibility
      }
    }
    case 'setAudience': {
      return { ...state, ...action.audience }
    }
    case 'setQuoteApprovalPolicy': {
      return {
        ...state,
        quoteApprovalPolicy: action.quoteApprovalPolicy
      }
    }
    case 'setBlueskyCrosspost': {
      return { ...state, blueskyCrosspost: action.blueskyCrosspost }
    }
    case 'setLanguage': {
      return { ...state, language: action.language }
    }
    case 'setSensitive': {
      return { ...state, sensitive: action.sensitive }
    }
    case 'setFitnessFile': {
      return {
        ...state,
        poll: {
          ...state.poll,
          showing: false
        },
        fitnessFile: {
          file: action.file,
          uploading: false
        },
        // Followers when a workout is attached; one attached before the
        // author's default is known waits for it (see getPostVisibility).
        visibility: state.visibility && getFitnessVisibility(state.visibility)
      }
    }
    case 'setFitnessFileUploading': {
      if (!state.fitnessFile) return state
      return {
        ...state,
        fitnessFile: {
          ...state.fitnessFile,
          uploading: action.uploading
        }
      }
    }
    case 'setFitnessFileUploaded': {
      if (!state.fitnessFile) return state
      return {
        ...state,
        fitnessFile: {
          ...state.fitnessFile,
          uploading: false,
          uploadedId: action.uploadedId
        }
      }
    }
    case 'removeFitnessFile': {
      // Still for followers at most: only the author widens a post's audience.
      return {
        ...state,
        visibility: getPostVisibility(state),
        fitnessFile: undefined
      }
    }
    default:
      return state
  }
}
