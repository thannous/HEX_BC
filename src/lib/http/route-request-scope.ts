import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { cache as reactCache, cacheSignal as reactCacheSignal } from "react";

/**
 * React's request cache, also inside a Route Handler. React `cache` memoizes during a server render only: in a Route
 * Handler it calls the function every time (Next docs, "Authentication": Route Handlers are not part of a render
 * pass). A Route Handler that runs its body in `runInRouteRequestScope` gets the same sharing as a page render: a
 * `requestCache` function answers once per call for the same arguments (primitives by value, objects by identity, a
 * thrown error memoized too), and nothing outlives the call. Outside that scope `requestCache` is React `cache`.
 */
type CacheNode = { settled: boolean; value?: unknown; error?: unknown; failed?: boolean; children: Map<unknown, CacheNode> };
type RouteScope = { roots: Map<unknown, CacheNode>; controller: AbortController };

const routeScope = new AsyncLocalStorage<RouteScope>();

function emptyNode(): CacheNode {
  return { settled: false, children: new Map() };
}

export function requestCache<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  const rendered = reactCache(fn);
  return (...args: Args) => {
    const scope = routeScope.getStore();
    if (!scope) return rendered(...args);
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

/** React `cacheSignal`: set during a render, and during a Route Handler call in a scope; aborted when either ends. */
export function requestCacheSignal(): AbortSignal | null {
  return routeScope.getStore()?.controller.signal ?? reactCacheSignal();
}

/** One Route Handler call as one request: its `requestCache` reads are shared within it, and none outlives it. */
export async function runInRouteRequestScope<T>(run: () => Promise<T>): Promise<T> {
  const controller = new AbortController();
  try {
    return await routeScope.run({ roots: new Map(), controller }, run);
  } finally {
    controller.abort();
  }
}
