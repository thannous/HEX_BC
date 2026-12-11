import { afterEach, describe, expect, it, vi } from "vitest";
import { readFollow, type FollowQuery, type FollowRequest, type FollowResponse } from "@/lib/takeoff/plan-traces/drawn-follow";
import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { p, strokesOf } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";

import { createFollowReader } from "./followReader";

const strokes = strokesOf({ lines: [[[30, 50], [450, 50], [450, 80]], [[150, 50], [150, 80]]] });
const path = { type: "path", from: p(32, 50), point: p(450, 80), tolerance: 3 } as const;

function setup(dense = false) {
  const index = createDrawnSelectionIndex(dense ? strokesOf({ lines: [
    [[30, 50], [450, 50], [450, 80]], ...Array.from({ length: 4000 }, (_, i) => [[100, 200 + i / 10], [200, 200 + i / 10]] as const),
  ] }) : strokes);
  const posts: FollowRequest[] = [];
  const terminate = vi.fn();
  let deliver!: (data: FollowResponse) => void;
  let fail!: () => void;
  vi.stubGlobal("Worker", class {
    onmessage!: (event: { data: FollowResponse }) => void;
    onerror!: () => void;
    constructor() {
      deliver = data => this.onmessage({ data });
      fail = () => this.onerror();
    }
    terminate = terminate;
    postMessage(data: FollowRequest) { posts.push(structuredClone(data)); }
  });
  const reader = createFollowReader(index);
  const reply = (id: number, query: FollowQuery = path) => deliver({ id, ...readFollow(index, query) });
  return { reader, posts, reply, terminate, index, fail: () => fail() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("follow the drawing in a worker", () => {
  it("prepares dense sheets once before moving the pointer and leaves small ones local", () => {
    const small = setup();
    small.reader.prepare();
    expect(small.posts).toHaveLength(0);
    small.reader.dispose();
    const { reader, posts, terminate } = setup(true);
    reader.prepare();
    reader.prepare();
    expect(posts.map(message => message.type)).toEqual(["page"]);
    reader.request({ type: "preview", point: p(40, 50), tolerance: 2 }, vi.fn());
    expect(posts.map(message => message.type)).toEqual(["page", "preview"]);
    reader.dispose();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("posts one copy of the page, coalesces identical work, and reuses only the exact path", () => {
    const { reader, posts, reply, index } = setup();
    const first = vi.fn(), latest = vi.fn();
    reader.request(path, first);
    reader.request({ ...path }, latest);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual(structuredClone({ type: "page", strokes }));
    if (posts[0].type !== "page") throw new Error("Missing drawing");
    expect(posts[0].strokes.segments.buffer).not.toBe(strokes.segments.buffer);
    reply(1);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith(expect.objectContaining(readFollow(index, path)));
    reader.request(path, latest);
    expect(latest).toHaveBeenCalledTimes(2);
    expect(posts).toHaveLength(2);
    reader.request({ ...path, tolerance: 2.99 }, first);
    expect(posts).toHaveLength(3);
    reader.dispose();
  });

  it("retains only the last destination, drops stale replies and stops on page change", () => {
    const { reader, posts, reply, terminate } = setup();
    const done = vi.fn();
    reader.request(path, done);
    reader.request({ ...path, point: p(80, 50) }, done);
    const final = { ...path, point: p(149, 80) };
    reader.request(final, done);
    reply(1);
    expect(posts).toHaveLength(3);
    expect(posts[2]).toEqual({ id: 3, ...final });
    reply(1);
    expect(done).not.toHaveBeenCalled();
    reader.dispose();
    reply(3, final);
    expect(done).not.toHaveBeenCalled();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("previews the same geometry and cannot paint a cancelled hover over a path", () => {
    const { reader, index, posts, reply } = setup(true);
    const hover = vi.fn(), selected = vi.fn();
    const preview = { type: "preview", point: p(100, 50), tolerance: 2 } as const;
    expect(readFollow(index, preview)).toMatchObject({ type: "preview", points: expect.any(Array) });
    const cancel = reader.request(preview, hover);
    reader.request(path, selected);
    cancel?.();
    reply(1, preview);
    reply(2);
    expect(hover).not.toHaveBeenCalled();
    expect(selected).toHaveBeenCalledOnce();
    expect(posts).toHaveLength(3);
    reader.dispose();
  });

  it.each(["error", "timeout"])("recovers the exact requested geometry after a worker %s", (reason) => {
    vi.useFakeTimers();
    const { reader, index, reply, fail } = setup();
    const done = vi.fn();
    reader.request(path, done);
    if (reason === "error") fail();
    else vi.advanceTimersByTime(15_000);
    expect(done).toHaveBeenCalledWith(readFollow(index, path));
    reply(1);
    expect(done).toHaveBeenCalledOnce();
    reader.dispose();
  });
});
