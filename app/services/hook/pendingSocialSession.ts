/**
 * Social login session waiting for the user to agree to the Terms of Service
 * (`is_activated === false` from `/v3/sso/auth/social`).
 *
 * Kept in module memory ONLY: never persisted, never put into route params,
 * so the SSO token cannot leak into storage or navigation state.
 */
export type PendingSocialSession = {
  /** Token returned by /v3/sso/auth/social, used as Bearer for /v3/sso/me/term */
  ssoToken: string
  /** Token exchanged for the PM access token once terms are accepted */
  exchangeToken: string
  isFirst: boolean
}

let pending: PendingSocialSession | null = null

export const pendingSocialSession = {
  set: (session: PendingSocialSession) => {
    pending = session
  },
  get: () => pending,
  clear: () => {
    pending = null
  },
}
