import { vi } from "vitest";

// How long a `vi.waitFor` looks for something that is on its way, in every project. Vitest's default second is short of
// what a busy runner takes to start a process or to hash a PDF; a wait that is over returns at once, so only a real
// failure waits longer. A test that needs another limit still names its own.
const waitFor = vi.waitFor;
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === "number" ? options : { timeout: 10_000, ...options });
