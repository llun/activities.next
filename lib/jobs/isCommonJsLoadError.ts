const COMMONJS_LOAD_ERRORS = new Set<unknown>([
  'ERR_MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_REQUIRE_ESM'
])

/**
 * Whether a lazy `import()` in a job failed because this process cannot load
 * the module: the hosted PDS modules import `@atproto/*`, which the CommonJS
 * queue worker cannot load. Hosted accounts are served by the app process, so
 * the worker logs and drops such a job rather than retrying it.
 */
export const isCommonJsLoadError = (error: unknown): boolean =>
  COMMONJS_LOAD_ERRORS.has((error as { code?: unknown } | null)?.code)
