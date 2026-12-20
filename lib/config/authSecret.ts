/**
 * The secret better-auth signs cookies with (`secretPhase` in the full config).
 * Apart so that proxy.ts can read it without the `@/lib/config` barrel.
 */
export const getAuthSecretConfig = (): string =>
  process.env.ACTIVITIES_SECRET_PHASE || ''
