import { clientText } from "@/lib/text/client-text";
/** What a person reads when a request never reached the server, or its answer never came back. */
export const CONNECTION_LOST_MESSAGE = "Connexion interrompue. Réessayez.";

/** The same, for a creation that no key protects: it may have been saved, and doing it again would double it. */
export const OUTCOME_UNKNOWN_MESSAGE = "Connexion interrompue. L'enregistrement a peut-être eu lieu : vérifiez avant de recommencer.";

/** A server or gateway can fail after a write has committed, before the receipt reaches the browser. */
export function isUncertainWriteStatus(status: number): boolean {
  return status === 408 || status >= 500;
}

// The words each browser (and Node) gives to a fetch that failed: Chrome, Safari, Firefox, undici, a cut stream.
const CONNECTION_FAILURE =
  /failed to fetch|load failed|networkerror|network error|network request failed|network connection was lost|appears to be offline|fetch failed/i;

const FRENCH =
  /[àâçéèêëîïôùûœ]|(?<![\p{L}\d])(?:le|la|les|un|une|des|du|de|est|sont|pas|ou|aux?|en|avec|pour|sur|ce|cette|ces|vous|votre|vos|aucune?|introuvables?|invalides?|illisibles?|indisponibles?)(?![\p{L}\d])|(?<!\p{L})(?:[cdjlmnst]|qu)['’]\p{L}/iu;
const ENGLISH =
  /(?<![\p{L}\d])(?:the|is|are|was|were|has|have|not|of|for|with|and|to|too|from|by|cannot|can|invalid|unexpected|undefined|exceeded|failed|denied|violates|must|unable|missing|unauthorized|forbidden|found|error|aborted|timed|timeout|already|exists|required|unknown|server|bad|gateway|request|null|value)(?![\p{L}\d])/iu;

/** Whether a failure's text is the browser's own words for a lost connection. */
export function isConnectionFailure(message: string): boolean {
  return CONNECTION_FAILURE.test(message);
}

/** A sentence our code wrote for the person, against a text of the browser, a library or the database. */
function isOurSentence(message: string): boolean {
  if (!message || /^[[{<]/.test(message)) return false;
  // Identifiers and excerpts in double quotes say nothing of the language of the sentence.
  const prose = message.replace(/"[^"]*"/g, " ");
  return FRENCH.test(prose) || !ENGLISH.test(prose);
}

/**
 * The text to show for a failure: « Connexion interrompue. Réessayez. » when the network failed, the error's own
 * message when it is one of our French sentences, else `fallback`, the sentence of the action that failed.
 * Takes whatever was caught or returned: an `Error`, a database error object, anything. Pass
 * `OUTCOME_UNKNOWN_MESSAGE` for a creation sent without a key.
 */
export function userErrorMessage(cause: unknown, fallback: string, connectionLost: string = CONNECTION_LOST_MESSAGE): string {
  if (typeof cause !== "object" || cause === null || !("message" in cause) || typeof cause.message !== "string") {
    return fallback;
  }
  const message = cause.message.trim();
  if (isConnectionFailure(message)) return connectionLost;
  // React masks the text of an error a server action throws, and marks it with a digest. A SyntaxError is a body
  // that did not parse: it may quote anything.
  if ("digest" in cause || cause instanceof SyntaxError) return fallback;
  return isOurSentence(message) ? clientText(message) : fallback;
}
