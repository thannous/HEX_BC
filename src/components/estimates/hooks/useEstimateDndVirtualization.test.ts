import { act,renderHook } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach,describe,expect,it,vi } from "vitest";

import {
useEstimateDndVirtualization,
} from "@/components/estimates/hooks/useEstimateDndVirtualization";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EditorEstimateItem = EstimateItem & { _clientKey?: string };

function indexById(groups: Map<string, EstimateItem[]>) {
  const index = new Map<string, EstimateItem>();
  groups.forEach((items) => items.forEach((item) => index.set(item.id, item)));
  return index;
}

const mockUseVirtualList = vi.fn();

vi.mock("@/hooks/useVirtualList", () => ({
  useVirtualList: (input: unknown) => mockUseVirtualList(input),
}));

function createItem(partial: Partial<EditorEstimateItem>): EditorEstimateItem {
  return {
    id: "",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    title: "",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 0,
    line_total_ht_cents: 0,
    position: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    created_at: new Date().toISOString(),
    ...partial,
  } as EstimateItem;
}

describe("useEstimateDndVirtualization", () => {
  beforeEach(() => {
    mockUseVirtualList.mockReset();
    mockUseVirtualList.mockReturnValue({
      scrollRef: createRef<HTMLDivElement>(),
      virtualItems: [],
      totalSize: 0,
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
      isVirtualized: false,
    });
  });

  it("keeps root sections at root when dragging over another root section", () => {
    const sectionA = createItem({ id: "section-a", item_type: "section", position: 1 });
    const sectionB = createItem({ id: "section-b", item_type: "section", position: 2 });

    const itemsByParent = new Map<string, EstimateItem[]>([["root", [sectionA, sectionB]]]);
    const onReorder = vi.fn();
    const onMoveItem = vi.fn();
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");

    const { result } = renderHook(() =>
      useEstimateDndVirtualization({
        canReorder: true,
        maxSectionDepth: 1,
        itemsByParent,
        itemById: indexById(itemsByParent),
        onReorder,
        onMoveItem,
        hasVisibleRows: true,
        getVisibleItems: (parentId) => itemsByParent.get(parentId ?? "root") ?? [],
        depthMap: new Map([
          ["section-a", 0],
          ["section-b", 0],
        ]),
        suggestionsByItemId: new Map(),
        tableCardRef,
      })
    );

    act(() => {
      result.current.handleDragEnd({
        active: { id: "section-a", data: { current: { parentId: null } } },
        over: { id: "section-b", data: { current: { parentId: null } } },
      } as never);
    });

    expect(onReorder).toHaveBeenCalledWith(null, ["section-b", "section-a"]);
    expect(onMoveItem).not.toHaveBeenCalled();
  });

  it("allows nesting a root section when depth configuration permits it", () => {
    const sectionA = createItem({ id: "section-a", item_type: "section", position: 1 });
    const sectionB = createItem({ id: "section-b", item_type: "section", position: 2 });

    const itemsByParent = new Map<string, EstimateItem[]>([["root", [sectionA, sectionB]]]);
    const onReorder = vi.fn();
    const onMoveItem = vi.fn();
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");

    const { result } = renderHook(() =>
      useEstimateDndVirtualization({
        canReorder: true,
        maxSectionDepth: 2,
        itemsByParent,
        itemById: indexById(itemsByParent),
        onReorder,
        onMoveItem,
        hasVisibleRows: true,
        getVisibleItems: (parentId) => itemsByParent.get(parentId ?? "root") ?? [],
        depthMap: new Map([
          ["section-a", 0],
          ["section-b", 0],
        ]),
        suggestionsByItemId: new Map(),
        tableCardRef,
      })
    );

    act(() => {
      result.current.handleDragEnd({
        active: { id: "section-a", data: { current: { parentId: null } } },
        over: { id: "section-b", data: { current: { parentId: null } } },
      } as never);
    });

    expect(onReorder).not.toHaveBeenCalled();
    expect(onMoveItem).toHaveBeenCalledWith(
      "section-a",
      null,
      "section-b",
      ["section-b"],
      ["section-a"]
    );
  });

  it("allows dropping a line into a section that already has subsections", () => {
    const sectionRoot = createItem({ id: "section-root", item_type: "section" });
    const sectionChild = createItem({
      id: "section-child",
      item_type: "section",
      parent_id: "section-root",
    });
    const sectionSource = createItem({ id: "section-source", item_type: "section" });
    const lineSource = createItem({
      id: "line-source",
      item_type: "line",
      parent_id: "section-source",
    });

    const itemsByParent = new Map<string, EstimateItem[]>([
      ["root", [sectionRoot, sectionSource]],
      ["section-root", [sectionChild]],
      ["section-source", [lineSource]],
    ]);

    const onReorder = vi.fn();
    const onMoveItem = vi.fn();
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");

    const { result } = renderHook(() =>
      useEstimateDndVirtualization({
        canReorder: true,
        maxSectionDepth: 3,
        itemsByParent,
        itemById: indexById(itemsByParent),
        onReorder,
        onMoveItem,
        hasVisibleRows: true,
        getVisibleItems: (parentId) => itemsByParent.get(parentId ?? "root") ?? [],
        depthMap: new Map([
          ["section-root", 0],
          ["section-child", 1],
          ["section-source", 0],
          ["line-source", 1],
        ]),
        suggestionsByItemId: new Map(),
        tableCardRef,
      })
    );

    act(() => {
      result.current.handleDragEnd({
        active: { id: "line-source", data: { current: { parentId: "section-source" } } },
        over: { id: "section-root", data: { current: { parentId: null } } },
      } as never);
    });

    expect(onReorder).not.toHaveBeenCalled();
    expect(onMoveItem).toHaveBeenCalledWith(
      "line-source",
      "section-source",
      "section-root",
      [],
      ["section-child", "line-source"]
    );
  });

  it("moves a line from chapter to subchapter with exact target parent id", () => {
    const lot = createItem({ id: "lot-1", item_type: "section" });
    const chapter = createItem({
      id: "chapter-1",
      item_type: "section",
      parent_id: "lot-1",
    });
    const subchapter = createItem({
      id: "subchapter-1",
      item_type: "section",
      parent_id: "chapter-1",
    });
    const sourceChapter = createItem({ id: "chapter-source", item_type: "section" });
    const sourceLine = createItem({
      id: "line-source",
      item_type: "line",
      parent_id: "chapter-source",
    });

    const itemsByParent = new Map<string, EstimateItem[]>([
      ["root", [lot, sourceChapter]],
      ["lot-1", [chapter]],
      ["chapter-1", [subchapter]],
      ["chapter-source", [sourceLine]],
      ["subchapter-1", []],
    ]);

    const onReorder = vi.fn();
    const onMoveItem = vi.fn();
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");

    const { result } = renderHook(() =>
      useEstimateDndVirtualization({
        canReorder: true,
        maxSectionDepth: 4,
        itemsByParent,
        itemById: indexById(itemsByParent),
        onReorder,
        onMoveItem,
        hasVisibleRows: true,
        getVisibleItems: (parentId) => itemsByParent.get(parentId ?? "root") ?? [],
        depthMap: new Map([
          ["lot-1", 0],
          ["chapter-1", 1],
          ["subchapter-1", 2],
          ["chapter-source", 0],
          ["line-source", 1],
        ]),
        suggestionsByItemId: new Map(),
        tableCardRef,
      })
    );

    act(() => {
      result.current.handleDragEnd({
        active: { id: "line-source", data: { current: { parentId: "chapter-source" } } },
        over: { id: "subchapter-1", data: { current: { parentId: "chapter-1" } } },
      } as never);
    });

    expect(onReorder).not.toHaveBeenCalled();
    expect(onMoveItem).toHaveBeenCalledWith(
      "line-source",
      "chapter-source",
      "subchapter-1",
      [],
      ["line-source"]
    );
  });

  it("hands the rows the same sensors and sortable ids while the window scrolls", () => {
    const section = createItem({ id: "section-a", item_type: "section", position: 1 });
    const lines = Array.from({ length: 40 }, (_, index) =>
      createItem({ id: `line-${index}`, parent_id: "section-a", position: index + 1 })
    );
    const itemsByParent = new Map<string, EstimateItem[]>([
      ["root", [section]],
      ["section-a", lines],
    ]);
    const getVisibleItems = (parentId: string | null) => itemsByParent.get(parentId ?? "root") ?? [];
    const depthMap = new Map<string, number>([["section-a", 0], ...lines.map((line) => [line.id, 1] as [string, number])]);
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");
    const stableInput = {
      canReorder: true,
      maxSectionDepth: 2,
      itemsByParent,
      itemById: indexById(itemsByParent),
      onReorder: vi.fn(),
      onMoveItem: vi.fn(),
      hasVisibleRows: true,
      getVisibleItems,
      depthMap,
      suggestionsByItemId: new Map(),
      virtualization: { enabled: true },
      tableCardRef,
    };
    const windowOf = (start: number) => ({
      scrollRef: createRef<HTMLDivElement>(),
      virtualItems: Array.from({ length: 10 }, (_, offset) => ({ index: start + offset, start: 0, size: 35 })),
      totalSize: 41 * 35,
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
      isVirtualized: true,
    });
    mockUseVirtualList.mockReturnValue(windowOf(0));

    const { result, rerender } = renderHook(() => useEstimateDndVirtualization(stableInput));
    const first = result.current;

    // One line leaves the window, one comes in: a scroll step.
    mockUseVirtualList.mockReturnValue(windowOf(1));
    rerender();

    // dnd-kit hands these to every mounted row through its contexts: a new
    // identity here renders every row again for each scroll step.
    expect(result.current.sensors).toBe(first.sensors);
    expect(result.current.virtualizedSortableIds).toBe(first.virtualizedSortableIds);
    // Every row of the list, mounted or not, so that the order of a drop is known.
    expect(result.current.virtualizedSortableIds).toEqual(["section-a", ...lines.map((line) => line.id)]);
  });

  it("keeps virtualizedSortableIds reference stable when row values change without changing row order", () => {
    const section = createItem({ id: "section-a", item_type: "section", position: 1 });
    const line1 = createItem({ id: "line-1", parent_id: "section-a", item_type: "line", title: "Tube", position: 1 });
    const line2 = createItem({ id: "line-2", parent_id: "section-a", item_type: "line", title: "Coude", position: 2 });
    const tableCardRef = createRef<HTMLDivElement>();
    tableCardRef.current = document.createElement("div");

    mockUseVirtualList.mockReturnValue({
      scrollRef: createRef<HTMLDivElement>(),
      virtualItems: [
        { index: 0, start: 0, size: 35 },
        { index: 1, start: 35, size: 35 },
        { index: 2, start: 70, size: 35 },
      ],
      totalSize: 105,
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
      isVirtualized: true,
    });

    const buildInput = (currentLines: EstimateItem[]) => {
      const itemsByParent = new Map<string, EstimateItem[]>([
        ["root", [section]],
        ["section-a", currentLines],
      ]);
      return {
        canReorder: true,
        maxSectionDepth: 2,
        itemsByParent,
        itemById: indexById(itemsByParent),
        onReorder: vi.fn(),
        onMoveItem: vi.fn(),
        hasVisibleRows: true,
        getVisibleItems: (parentId: string | null) => itemsByParent.get(parentId ?? "root") ?? [],
        depthMap: new Map<string, number>([
          ["section-a", 0],
          ["line-1", 1],
          ["line-2", 1],
        ]),
        suggestionsByItemId: new Map(),
        virtualization: { enabled: true },
        tableCardRef,
      };
    };

    const { result, rerender } = renderHook(
      ({ currentLines }: { currentLines: EstimateItem[] }) =>
        useEstimateDndVirtualization(buildInput(currentLines)),
      { initialProps: { currentLines: [line1, line2] } }
    );

    // The full index only describes structure. The renderer reads cell values on demand.
    const indexedLine = result.current.flattenedRows[1];
    expect(indexedLine).toMatchObject({ kind: "item", item: line1, depth: 1 });
    expect(indexedLine).not.toHaveProperty("unitValue");
    expect(indexedLine).not.toHaveProperty("supplyTypeValue");
    expect(indexedLine).not.toHaveProperty("qualityFlags");
    const initialIds = result.current.virtualizedSortableIds;
    expect(initialIds).toEqual(["section-a", "line-1", "line-2"]);

    rerender({
      currentLines: [{ ...line1, title: "Tube acier modifié", unit_price_ht_cents: 4500 }, line2],
    });
    expect(result.current.virtualizedSortableIds).toBe(initialIds);

    rerender({
      currentLines: [line2, line1],
    });
    expect(result.current.virtualizedSortableIds).not.toBe(initialIds);
    expect(result.current.virtualizedSortableIds).toEqual(["section-a", "line-2", "line-1"]);
  });
});
