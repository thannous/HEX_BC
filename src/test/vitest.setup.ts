import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

// Testing Library installs these hooks only when Vitest globals are enabled.
// Our explicit imports need the same environment declaration. React act and
// awaited interactions still perform synchronization; this flag also preserves
// warnings for updates outside act in reused VM workers.
const reactEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
beforeAll(() => {
  previousActEnvironment = reactEnvironment.IS_REACT_ACT_ENVIRONMENT;
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

// Vitest runs without `globals`, so Testing Library cannot install its own
// auto-cleanup (it looks for a global `afterEach`). Without this hook, roots
// rendered by a test stay mounted until the file ends: React keeps scheduler
// work queued on `setImmediate`, and that callback can run after Vitest has
// torn down the jsdom environment, throwing `ReferenceError: window is not
// defined` as an unhandled error attributed to whichever file was running.
// Unmounting after each test flushes that work while `window` still exists.
afterEach(() => {
  cleanup();
});

// UI SDK opens its popups in the top layer through the Popover API and waits for their
// animations; jsdom has neither. These are the gap-filling stubs its testing guide gives
// (node_modules/@ui-sdk/react/docs/core.md, « Testing in a Framework »), plus the paint
// timeline it reads before its first render, and the visibility test it uses to find where
// focus starts: without layout, jsdom has no box to offer and a dialog would focus itself.
// They leave native popup behaviour untested: that belongs to the browser journeys.
if (typeof window !== "undefined") {
  const htmlProto = HTMLElement.prototype as unknown as Record<string, unknown>;
  htmlProto.showPopover ??= function () {};
  htmlProto.hidePopover ??= function () {};
  (Element.prototype as unknown as Record<string, unknown>).getAnimations ??= () => [];
  const displayed = (element: Element | null): boolean =>
    !element || (getComputedStyle(element).display !== "none" && displayed(element.parentElement));
  (Element.prototype as unknown as Record<string, unknown>).checkVisibility ??= function (this: Element) {
    return displayed(this) && getComputedStyle(this).visibility !== "hidden";
  };
  (performance as unknown as Record<string, unknown>).getEntriesByType ??= () => [];
  document.head.append(
    Object.assign(document.createElement("style"), { textContent: "[popover] { display: block !important }" }),
  );
}

// `configurable` must be explicit. In the forks pool, Vitest predefines every
// window key, `matchMedia` included, on the Node global as a configurable
// accessor, and this call keeps that attribute. The jsdom project runs in the
// vmForks pool, whose jsdom window has no such key: the new property would
// default to non-configurable, and `EstimateEditorTable.integration.test.tsx`
// could no longer redefine `matchMedia` for its mobile cases.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

// jsdom lacks the layout APIs that headless UI primitives call on mount, and
// its pointer capture refuses synthetic pointers (see below). Each shim is left
// `writable` and `configurable` so a test can still swap in its own spy, which
// must keep winning over these defaults.
if (typeof globalThis.ResizeObserver !== "function") {
  Object.defineProperty(globalThis, "ResizeObserver", {
    writable: true,
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}

if (typeof globalThis.Element === "function") {
  const elementProto = globalThis.Element.prototype as unknown as Record<
    string,
    unknown
  >;

  const install = (name: string, impl: (...args: never[]) => unknown) =>
    Object.defineProperty(elementProto, name, {
      writable: true,
      configurable: true,
      value: impl,
    });

  // `scrollIntoView` is absent from jsdom: this shim is *gap-filling*, installed
  // only when the real thing is missing.
  if (typeof elementProto.scrollIntoView !== "function") {
    install("scrollIntoView", () => {});
  }

  // Menus, selects and canvases call the pointer-capture trio while resolving
  // a press. These shims replace jsdom's own. jsdom has none before 31.1. From
  // 31.1 it models a single mouse (pointer id 1) that no dispatched event ever
  // makes active: `setPointerCapture` and `releasePointerCapture` throw
  // `NotFoundError` for any other id, including the 0 `PointerEvent` defaults to
  // and the touch or pen ids tests pass to `fireEvent`, whereas in a browser the
  // pointer that fired the event is active (#1521: two unhandled errors from the
  // Intake canvas tests). Here capture does nothing and is never held.
  install("hasPointerCapture", () => false);
  install("setPointerCapture", () => {});
  install("releasePointerCapture", () => {});
}

// jsdom ships no `PointerEvent`, so `userEvent`'s pointer sequences fall back to
// mouse events and any `new PointerEvent(...)` in component code throws.
// MouseEvent carries every property these primitives read.
if (typeof globalThis.PointerEvent !== "function") {
  Object.defineProperty(globalThis, "PointerEvent", {
    writable: true,
    configurable: true,
    value: globalThis.MouseEvent,
  });
}
