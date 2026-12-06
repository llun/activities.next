import { PDS_OAUTH_SUPPORTED_SCOPES } from './par'

/**
 * The atproto authorization server metadata (RFC 8414, atproto profile) for
 * `issuer` (`https://<pds hostname>`). The reference provider's values: PAR is
 * required, PKCE S256 only, DPoP-bound tokens, client metadata documents.
 */
export const getPdsOAuthAuthorizationServerMetadata = (issuer: string) => ({
  issuer,
  authorization_endpoint: `${issuer}/api/atproto-oauth/authorize`,
  token_endpoint: `${issuer}/api/atproto-oauth/token`,
  pushed_authorization_request_endpoint: `${issuer}/api/atproto-oauth/par`,
  revocation_endpoint: `${issuer}/api/atproto-oauth/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  token_endpoint_auth_signing_alg_values_supported: ['ES256', 'ES256K'],
  dpop_signing_alg_values_supported: ['ES256', 'ES256K'],
  scopes_supported: [...PDS_OAUTH_SUPPORTED_SCOPES],
  subject_types_supported: ['public'],
  authorization_response_iss_parameter_supported: true,
  require_pushed_authorization_requests: true,
  client_id_metadata_document_supported: true,
  request_parameter_supported: false,
  request_uri_parameter_supported: true,
  require_request_uri_registration: true,
  protected_resources: [issuer]
})

/** The protected resource metadata (RFC 9728) for `issuer`. */
export const getPdsOAuthProtectedResourceMetadata = (issuer: string) => ({
  resource: issuer,
  authorization_servers: [issuer],
  scopes_supported: [],
  bearer_methods_supported: ['header'],
  resource_documentation: 'https://atproto.com'
})
