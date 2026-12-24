/**
 * An error whose author guarantees a message free of credentials, account
 * identities and URLs. It is the only message a phase outside
 * SAFE_DIAGNOSTIC_PHASES surfaces; any other cause stays hidden.
 */
export class SafeDiagnosticError extends Error {
  override name = "SafeDiagnosticError";
}
