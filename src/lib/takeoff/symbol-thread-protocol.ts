/**
 * The messages between the server's process and its symbol thread (symbol-thread-server.ts, symbol-thread-work.ts): a
 * call names an operation and carries its arguments, which are copied (structured clone), except the plan's bytes and the
 * abort flag, held in shared memory and never copied. A call may ask its caller back (the plan's bytes, read with the
 * requester's own rights) before it answers.
 *
 * Each thread has its own clock: `performance.now()` counts from the thread's start. A deadline crosses as an instant
 * (`performance.timeOrigin` plus the deadline), read back on the other side with that side's own origin.
 */

export type ThreadPort = {
  postMessage(value: unknown): void;
  on(event: "message", listener: (value: unknown) => void): unknown;
};

export type ThreadCall = { kind: "call"; id: number; op: string; args: unknown; abort: Int32Array };
export type ThreadAbort = { kind: "abort"; id: number };
export type ThreadReply = { kind: "reply"; cb: number; ok: true; value: unknown } | { kind: "reply"; cb: number; ok: false; error: string };
export type ParentMessage = ThreadCall | ThreadAbort | ThreadReply;

export type ThreadResult = { kind: "result"; id: number; ok: true; value: unknown } | { kind: "result"; id: number; ok: false; error: string };
export type ThreadCallback = { kind: "callback"; id: number; cb: number; name: string };
export type ThreadMessage = ThreadResult | ThreadCallback;

/** A deadline of this thread's clock as an instant another thread reads with `fromInstant`. */
export function toInstant(deadline: number) {
  return Number.isFinite(deadline) ? performance.timeOrigin + deadline : deadline;
}

export function fromInstant(instant: number) {
  return Number.isFinite(instant) ? instant - performance.timeOrigin : instant;
}

/** A copy of the bytes in shared memory: handed to the thread as many times as needed without being copied again. */
export function sharedBytes(bytes: ArrayBuffer | Uint8Array) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (source.buffer instanceof SharedArrayBuffer) return source;
  const shared = new Uint8Array(new SharedArrayBuffer(source.byteLength));
  shared.set(source);
  return shared;
}

/**
 * Two ports joined in this process, for the tests: each message is copied as a thread's would be and delivered on a later
 * turn, so that the same protocol runs, and the modules the work imports are this process's own (and its test doubles).
 */
export function joinedPorts(): [ThreadPort, ThreadPort] {
  const listeners: [Array<(value: unknown) => void>, Array<(value: unknown) => void>] = [[], []];
  const port = (own: 0 | 1): ThreadPort => ({
    postMessage(value) {
      const copy = structuredClone(value);
      setImmediate(() => { for (const listener of listeners[own === 0 ? 1 : 0]) listener(copy); });
    },
    on(_event, listener) {
      listeners[own].push(listener);
    },
  });
  return [port(0), port(1)];
}
