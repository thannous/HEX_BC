/** What a failure says: its own message when it has one, else the sentence of the action that failed. */
export function errorMessageOr(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
