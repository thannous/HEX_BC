/**
 * The layout refused the offer: published, its PDF would lose content. The message is for the user. A module of its own:
 * the server's process names the refusal without loading react-pdf (commercial-pdf-thread-server.ts).
 */
export class EstimatePdfRefusal extends Error {}
