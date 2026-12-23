/**
 * An OAuth 2.0 protocol error (RFC 6749 §5.2): the `error` code and a human
 * readable `error_description`. These endpoints answer this shape rather than
 * the Mastodon `{ error }` body, because OAuth clients read `error` and
 * `error_description`; see `http.ts`.
 */
export class PdsOAuthError extends Error {
  constructor(
    readonly error: string,
    message: string,
    readonly statusCode = 400,
    readonly headers?: Record<string, string>
  ) {
    super(message)
    this.name = new.target.name
  }
}

/** The DPoP proof is missing a fresh nonce; the answer carries a new one. */
export class PdsOAuthDpopNonceError extends PdsOAuthError {
  constructor() {
    super(
      'use_dpop_nonce',
      'Authorization server requires nonce in DPoP proof',
      400
    )
  }
}

export const invalidClientError = (): PdsOAuthError =>
  new PdsOAuthError('invalid_client', 'Client authentication failed')

/** `invalid_client`, for a document that may be good but could not be read. */
export class PdsOAuthClientUnavailableError extends PdsOAuthError {
  constructor() {
    super('invalid_client', 'Client authentication failed')
  }
}

export const invalidGrantError = (message: string): PdsOAuthError =>
  new PdsOAuthError('invalid_grant', message)

export const invalidDpopProofError = (
  message = 'Invalid DPoP proof'
): PdsOAuthError => new PdsOAuthError('invalid_dpop_proof', message)
