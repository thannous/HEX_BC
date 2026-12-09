import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWorkspaceFreeArea, type WorkspaceFreeInsets } from "./useWorkspaceFreeArea";

let observers: Array<() => void> = [];
const rendered = vi.fn<(value: WorkspaceFreeInsets | null) => void>();
const renders = () => rendered.mock.calls.length;
const shown = () => rendered.mock.lastCall?.[0];

function box(left: number, top: number, right: number, bottom: number) {
  return () => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

function Probe() {
  const ref = useRef<HTMLDivElement>(null);
  const free = useWorkspaceFreeArea(ref);
  const [, setCount] = useState(0);
  rendered(free);
  return (
    <div data-workspace="">
      <div ref={ref} data-testid="canvas" />
      <div data-workspace-slot="bottom"><div data-testid="toolbar" /></div>
      <button type="button" onClick={() => setCount((count) => count + 1)}>Autre état</button>
    </div>
  );
}

const sizesChanged = () => act(() => {
  for (const notify of observers) notify();
});

beforeEach(() => {
  observers = [];
  rendered.mockReset();
  vi.stubGlobal("ResizeObserver", class {
    constructor(notify: () => void) {
      observers.push(notify);
    }
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useWorkspaceFreeArea", () => {
  it("ne rend pas l'écran à nouveau quand les parties gardent leur place", () => {
    render(<Probe />);
    // Another update just committed: React can no longer tell beforehand that an unchanged state needs no render.
    fireEvent.click(screen.getByRole("button", { name: "Autre état" }));
    const before = renders();
    sizesChanged();
    sizesChanged();
    expect(renders()).toBe(before);
  });

  it("suit une partie qui change de taille", () => {
    render(<Probe />);
    screen.getByTestId("canvas").getBoundingClientRect = box(0, 0, 1000, 800);
    screen.getByTestId("toolbar").getBoundingClientRect = box(100, 700, 900, 780);
    sizesChanged();
    expect(shown()).toEqual({ top: 0, right: 0, bottom: 100, left: 0 });
    screen.getByTestId("toolbar").getBoundingClientRect = box(100, 650, 900, 780);
    sizesChanged();
    expect(shown()).toEqual({ top: 0, right: 0, bottom: 150, left: 0 });
  });
});
