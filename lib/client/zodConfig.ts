import { z } from 'zod'

// Zod probes `new Function('')` the first time it builds a schema, to decide
// whether it may JIT-compile parsers. The production CSP has no 'unsafe-eval',
// so the probe is blocked and the browser reports a securitypolicyviolation
// even though zod catches the throw. jitless skips the probe; parsing is the
// same. Every client-reachable module that imports `zod` imports this module
// (enforced by `lib/clientImportGraph.test.ts`), so `jitless` is set before
// any schema is constructed in the browser (pages and workers). Server
// processes (API, jobs) share some of these modules and keep zod's faster
// compiled parsers.
const isBrowser =
  typeof window !== 'undefined' ||
  typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !==
    'undefined'
if (isBrowser) {
  z.config({ jitless: true })
}
