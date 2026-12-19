/**
 * The application's origin for the links written in an e-mail: scheme and host only, https (http on the loopback).
 * It comes from the deployment's configuration, never from a request, so that a link cannot be pointed elsewhere.
 */
export function emailAppOrigin(origin: string | undefined): string {
  if (!origin) throw new Error("Missing email origin.");
  const url = new URL(origin);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error("Invalid email origin.");
  }
  return url.origin;
}
