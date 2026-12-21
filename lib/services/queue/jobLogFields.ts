// Which job a queue log line is about: its name and id, never its data (an
// inbox job's data is a remote activity, a mail job's is an address).
export const jobLogFields = (
  message: unknown
): { jobName?: string; jobId?: string } => {
  if (!message || typeof message !== 'object') return {}
  const { name, id } = message as { name?: unknown; id?: unknown }
  return {
    ...(typeof name === 'string' && name ? { jobName: name } : {}),
    ...(typeof id === 'string' && id ? { jobId: id } : {})
  }
}
