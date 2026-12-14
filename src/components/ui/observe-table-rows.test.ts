import { afterEach, expect, it, vi } from "vitest";

import { observeTableRows } from "./observe-table-rows";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps a reader's jump past the first groups while a late size estimate is pending", async () => {
  const table = document.createElement("table");
  const groups = Array.from({ length: 3 }, () => {
    const body = table.createTBody();
    body.insertRow();
    return body;
  });
  let resize!: (entries: { target: HTMLTableSectionElement; borderBoxSize: { blockSize: number }[] }[]) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof resize) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  let intersect!: (entries: { isIntersecting: boolean }[]) => void;
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const deliver = (blockSize: number) => resize(groups.map(target => ({ target, borderBoxSize: [{ blockSize }] })));
  const size = () => table.style.getPropertyValue("--observed-row-size");
  const start = vi.spyOn(groups[0], "getBoundingClientRect");
  const cleanup = observeTableRows(groups[0])!;

  // The reader jumps after measurement but before the queued style write.
  deliver(60);
  start.mockReturnValue(new DOMRect(0, -4000, 400, 60));
  await frame();
  expect(size()).toBe("");
  expect(observe).toHaveBeenCalledWith(groups[0]);
  deliver(72);
  await frame();
  expect(size()).toBe("");
  expect(observe).toHaveBeenCalledOnce();

  // An intersection delivered after another jump must not move the reader either.
  intersect([{ isIntersecting: true }]);
  await frame();
  expect(size()).toBe("");
  start.mockReturnValue(new DOMRect(0, 120, 400, 72));
  intersect([{ isIntersecting: false }, { isIntersecting: true }]);
  await frame();
  expect(size()).toBe("72px");
  expect(disconnect).toHaveBeenCalledOnce();

  start.mockReturnValue(new DOMRect(0, -5000, 400, 62));
  deliver(62);
  await frame();
  expect(size()).toBe("72px");
  cleanup();
  expect(disconnect).toHaveBeenCalledTimes(2);
  start.mockReturnValue(new DOMRect(0, 0, 400, 62));
  intersect([{ isIntersecting: true }]);
  await frame();
  expect(size()).toBe("");
});
