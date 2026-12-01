import { AsyncLocalStorage } from "node:async_hooks";

/**
 * React's request cache for tests. Outside the react-server build `cache()` never memoizes and
 * `cacheSignal()` is always null, so a test that checks what a request shares mocks "react" with these:
 *
 *   vi.mock("react", async (importOriginal) => ({
 *     ...(await importOriginal<typeof import("react")>()),
 *     ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
 *   }));
 *
 * Like React, a call memoizes only inside a request (here `runInRequestScope`), per function, on its
 * arguments: primitives by value, objects by identity; a thrown error is memoized too.
 */
type CacheNode = { settled: boolean; value?: unknown; error?: unknown; failed?: boolean; children: Map<unknown, CacheNode> };
type RequestScope = { roots: Map<unknown, CacheNode>; controller: AbortController };

const requestScope = new AsyncLocalStorage<RequestScope>();

function emptyNode(): CacheNode {
  return { settled: false, children: new Map() };
}

function cache<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  return (...args: Args) => {
    const scope = requestScope.getStore();
    if (!scope) return fn(...args);
    let node = scope.roots.get(fn);
    if (!node) scope.roots.set(fn, (node = emptyNode()));
    for (const arg of args) {
      let child = node.children.get(arg);
      if (!child) node.children.set(arg, (child = emptyNode()));
      node = child;
    }
    if (node.settled) {
      if (node.failed) throw node.error;
      return node.value as Result;
    }
    try {
      const value = fn(...args);
      Object.assign(node, { settled: true, value });
      return value;
    } catch (error) {
      Object.assign(node, { settled: true, failed: true, error });
      throw error;
    }
  };
}

function cacheSignal(): AbortSignal | null {
  return requestScope.getStore()?.controller.signal ?? null;
}

export const reactRequestCacheMock = { cache, cacheSignal };

/** One server request: calls inside share their memoized answers, and nothing outlives it. */
export function runInRequestScope<T>(run: () => T): T {
  return requestScope.run({ roots: new Map(), controller: new AbortController() }, run);
}
