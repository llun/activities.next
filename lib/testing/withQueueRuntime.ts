/**
 * Runs `callback` as if the process were outside Vitest (no `VITEST`,
 * `NODE_ENV=production`), on Vercel or not, then puts the variables back. For
 * tests of the queue default (`getEffectiveQueueConfig` in
 * lib/config/queue.ts), which keeps the in-process NoQueue under tests.
 *
 * The variables are restored when the callback returns (or its promise
 * settles), not in an afterEach: the shared test setup's own hooks refuse to
 * run without `VITEST`, and they run before a file's afterEach.
 */
export function withQueueRuntime<T>(
  runtime: { vercel: boolean },
  callback: () => T
): T {
  const env = process.env as Record<string, string | undefined>
  const vars: Record<string, string | undefined> = {
    VITEST: undefined,
    NODE_ENV: 'production',
    VERCEL: runtime.vercel ? '1' : undefined
  }
  const saved = Object.fromEntries(
    Object.keys(vars).map((key) => [key, env[key]])
  )
  const assign = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete env[key]
      else env[key] = value
    }
  }
  assign(vars)
  let result: T
  try {
    result = callback()
  } catch (error) {
    assign(saved)
    throw error
  }
  if (result instanceof Promise) {
    return result.finally(() => assign(saved)) as T
  }
  assign(saved)
  return result
}
