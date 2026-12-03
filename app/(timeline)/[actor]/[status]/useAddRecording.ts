'use client'

import {
  type ChangeEvent,
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
  useState
} from 'react'

import {
  type StatusFitnessFileItem,
  addFitnessRecording,
  getApiErrorDescription
} from '@/lib/client'
import { sortStatusFitnessFiles } from '@/lib/utils/fitness'

import { getRecordingLabel } from './FitnessRecordingPicker'

export interface AddRecordingError {
  title: string
  description: string | null
  fileName: string
}

export interface AddRecording {
  /** The hidden file input the "Add recording" button opens. */
  inputRef: RefObject<HTMLInputElement | null>
  /** The button, so focus has somewhere to go when the Alert it follows goes. */
  buttonRef: RefObject<HTMLButtonElement | null>
  /** The file being added, while its request is in flight. */
  addingFileName: string | null
  addNotice: string | null
  addError: AddRecordingError | null
  chooseFile: () => void
  handleFileChange: (event: ChangeEvent<HTMLInputElement>) => Promise<void>
  /** "Choose another file" on the refusal: the same as the button. */
  chooseAnotherFile: () => void
  clearNotice: () => void
}

/**
 * "Add recording" on the activity page (owner only): uploads a file to
 * `POST /api/v1/fitness-files/recordings`, which adds it to this activity as
 * another recording when it overlaps it by the importers' rule, and refuses it
 * otherwise with the reason the Alert shows.
 */
export const useAddRecording = ({
  statusId,
  setFitnessFiles
}: {
  statusId: string
  setFitnessFiles: Dispatch<SetStateAction<StatusFitnessFileItem[]>>
}): AddRecording => {
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [addingFileName, setAddingFileName] = useState<string | null>(null)
  const [addNotice, setAddNotice] = useState<string | null>(null)
  const [addError, setAddError] = useState<AddRecordingError | null>(null)

  const chooseFile = () => {
    if (addingFileName) return
    inputRef.current?.click()
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Cleared at once, so choosing the same file again (after a refusal, say)
    // still fires a change.
    event.target.value = ''
    if (!file || addingFileName) return

    setAddingFileName(file.name)
    setAddNotice(null)
    setAddError(null)
    try {
      const added = await addFitnessRecording(statusId, file)
      // The server answers with only the id when it stored the recording but
      // could not read it back; the page shows it once it is reloaded.
      if (!added.fileName) {
        setAddNotice(
          `${file.name} was added as another recording. Reload the page to see it.`
        )
        return
      }
      setFitnessFiles((files) =>
        sortStatusFitnessFiles([
          ...files.filter((item) => item.id !== added.id),
          { ...added, isPrimary: false }
        ])
      )
      setAddNotice(
        `${getRecordingLabel(added)} was added as another recording.`
      )
    } catch (error) {
      setAddError({
        title:
          error instanceof Error && error.message
            ? error.message
            : "Couldn't add the recording",
        description: getApiErrorDescription(error),
        fileName: file.name
      })
    } finally {
      setAddingFileName(null)
    }
  }

  // Focus goes to the button BEFORE the Alert unmounts, so it is never dropped
  // to the page body, then the picker opens as from the button itself.
  const chooseAnotherFile = () => {
    buttonRef.current?.focus()
    setAddError(null)
    inputRef.current?.click()
  }

  return {
    inputRef,
    buttonRef,
    addingFileName,
    addNotice,
    addError,
    chooseFile,
    handleFileChange,
    chooseAnotherFile,
    clearNotice: () => setAddNotice(null)
  }
}
