/** What a dead-letter queue action answers (`DLQActionResult`). */
interface QueueActionResult {
  success: boolean
  error?: string
}

/**
 * Runs a queue action for a `ConfirmDialog`: a refusal throws, so the dialog
 * stays open and shows it.
 */
export const runQueueAction = async (
  action: () => Promise<QueueActionResult>
) => {
  const result = await action()
  if (!result.success) {
    throw new Error(result.error ?? 'The queue did not accept the change.')
  }
}
