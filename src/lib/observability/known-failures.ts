/**
 * The fixed words of the failures a JavaScript engine, React and Next name themselves, as regular expressions. A report
 * repeats these words and nothing around them: a message may hold a client, an amount or the address of the page, which
 * no list of patterns finds reliably. Loaded on every screen: what only the server meets is in delivered-event.ts.
 */
export const KNOWN_FAILURES = [
  "Cannot (?:read|set) properties of (?:undefined|null)",
  "(?:undefined|null) is not an object",
  "is not (?:a function|a constructor|iterable|defined)",
  "Can't find variable",
  "can't access property",
  "is (?:undefined|null)$",
  "before initialization",
  "Assignment to constant variable",
  "Maximum call stack size exceeded",
  "too much recursion",
  "Invalid (?:array length|time value)",
  "Failed to execute '[A-Za-z]{1,40}' on '[A-Za-z]{1,40}'",
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource",
  "Failed to load chunk",
  "Loading (?:CSS )?chunk",
  "An unexpected response was received from the server",
  "Minified React error #\\d{1,4}",
];

export const MESSAGE_WITHHELD = "Message withheld";
