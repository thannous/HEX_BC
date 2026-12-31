import { describe, expect, it } from "vitest";

import type { Database } from "@/types/database";

import {
  collectSubtreeItemIds,
  sortItemsForTreeRecreation,
} from "@/lib/estimates/editor-item-tree";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

function item(input: {
  id: string;
  parent_id?: string | null;
  position: number;
  item_type: "section" | "line";
}) {
  return {
    id: input.id,
    parent_id: input.parent_id ?? null,
    position: input.position,
    item_type: input.item_type,
  } as EstimateItem;
}

describe("item-tree subtree traversal", () => {
  it("collects a complete multi-level subtree without including unrelated branches", () => {
    const snapshot = [
      item({ id: "root", item_type: "section", position: 1 }),
      item({ id: "chapter", parent_id: "root", item_type: "section", position: 1 }),
      item({ id: "root-line", parent_id: "root", item_type: "line", position: 2 }),
      item({
        id: "subchapter",
        parent_id: "chapter",
        item_type: "section",
        position: 1,
      }),
      item({
        id: "nested-line",
        parent_id: "subchapter",
        item_type: "line",
        position: 1,
      }),
      item({ id: "other-root", item_type: "section", position: 2 }),
      item({
        id: "other-line",
        parent_id: "other-root",
        item_type: "line",
        position: 1,
      }),
    ];

    expect([...collectSubtreeItemIds(snapshot, "root")].sort()).toEqual([
      "chapter",
      "nested-line",
      "root",
      "root-line",
      "subchapter",
    ]);
  });

  it("terminates safely when corrupted input contains a parent cycle", () => {
    const snapshot = [
      item({ id: "cycle-a", parent_id: "cycle-c", item_type: "section", position: 1 }),
      item({ id: "cycle-b", parent_id: "cycle-a", item_type: "section", position: 1 }),
      item({ id: "cycle-c", parent_id: "cycle-b", item_type: "section", position: 1 }),
      item({ id: "outside", item_type: "line", position: 1 }),
    ];

    expect([...collectSubtreeItemIds(snapshot, "cycle-a")].sort()).toEqual([
      "cycle-a",
      "cycle-b",
      "cycle-c",
    ]);
  });
});

describe("item-tree recreation ordering", () => {
  it("sorts shuffled items parent-first across multiple levels and parents", () => {
    const snapshot = [
      item({ id: "grandchild-b", parent_id: "child-b", item_type: "line", position: 1 }),
      item({ id: "child-b", parent_id: "root-b", item_type: "section", position: 2 }),
      item({ id: "root-b", item_type: "section", position: 2 }),
      item({ id: "child-a-2", parent_id: "root-a", item_type: "line", position: 2 }),
      item({ id: "root-a", item_type: "section", position: 1 }),
      item({ id: "child-a-1", parent_id: "root-a", item_type: "line", position: 1 }),
      item({ id: "grandchild-a", parent_id: "child-b", item_type: "line", position: 2 }),
    ];

    expect(sortItemsForTreeRecreation(snapshot).map((entry) => entry.id)).toEqual([
      "root-a",
      "root-b",
      "child-a-1",
      "child-a-2",
      "child-b",
      "grandchild-b",
      "grandchild-a",
    ]);
  });

  it("treats an orphan as a recreation root while preserving its parent id", () => {
    const orphan = item({
      id: "orphan",
      parent_id: "missing-parent",
      item_type: "line",
      position: 9,
    });
    const snapshot = [
      item({ id: "child", parent_id: "root", item_type: "line", position: 1 }),
      orphan,
      item({ id: "root", item_type: "section", position: 1 }),
    ];

    const sorted = sortItemsForTreeRecreation(snapshot);

    expect(sorted.map((entry) => entry.id)).toEqual(["root", "orphan", "child"]);
    expect(sorted[1]?.parent_id).toBe("missing-parent");
  });
});
