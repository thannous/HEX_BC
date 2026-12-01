import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredEstimateTools } from "@/components/assistant/dock-context";

import { useEstimateAssistantTools } from "./useEstimateAssistantTools";

type Item = Parameters<typeof useEstimateAssistantTools>[0]["itemById"] extends ReadonlyMap<string, infer T> ? T : never;
type Props = Parameters<typeof useEstimateAssistantTools>[0];

// A draft whose only line without a price sits in a collapsed section; a priced line comes first.
const section = { id: "section-a", item_type: "section", parent_id: null, title: "Lot plomberie" } as Item;
const priced = { id: "line-priced", item_type: "line", parent_id: null, title: "Tube cuivre" } as Item;
const unpriced = { id: "line-unpriced", item_type: "line", parent_id: "section-a", title: "Vanne à sphère" } as Item;
const items = [priced, section, unpriced];
const itemById = new Map(items.map((item) => [item.id, item]));
const itemByClientKey = new Map(items.map((item) => [`key-${item.id}`, item]));
const row = (item: Item) => ({ rowId: `key-${item.id}`, columnKeys: ["quantity"] });
const children = (parentId: string | null) => items.filter((item) => item.parent_id === parentId);

function setup(initial: Partial<Props> = {}) {
  let tools: RegisteredEstimateTools | null = null;
  const dock = { registerEstimateTools: (value: RegisteredEstimateTools) => { tools = value; return () => { tools = null; }; } };
  const wrapper = ({ children: content }: { children: ReactNode }) => (
    <AssistantDockContext.Provider value={dock as never}>{content}</AssistantDockContext.Provider>
  );
  const navigation = { selectCell: vi.fn() };
  const onQualityFilterChange = vi.fn();
  const expandSection = vi.fn();
  const props: Props = {
    versionId: "version-1", rows: [row(priced), row(section)], itemByClientKey, itemById,
    qualityFlagsByItemId: { [unpriced.id]: ["missing_price"] }, missingPrices: 1, qualityFilter: "all_lines", onQualityFilterChange,
    isReadOnly: false, navigation, isComparable: () => true, compareSuppliers: vi.fn(),
    getVisibleItems: children, collapsedSectionIds: new Set([section.id]), expandSection, ...initial,
  };
  const hook = renderHook((next: Props) => useEstimateAssistantTools(next), { initialProps: props, wrapper });
  return { hook, props, navigation, onQualityFilterChange, expandSection, tools: () => tools! };
}

it("opens the collapsed section of the first line without a price, filters the grid and focuses that line", () => {
  const { hook, props, navigation, onQualityFilterChange, expandSection, tools } = setup();
  act(() => tools().showMissingPrices());
  expect(expandSection).toHaveBeenCalledWith(section.id);
  expect(onQualityFilterChange).toHaveBeenCalledWith("missing_price");
  expect(navigation.selectCell).not.toHaveBeenCalled();

  // The editor applies the filter and opens the section: the line is rendered.
  hook.rerender({ ...props, qualityFilter: "missing_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).toHaveBeenCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: true });
});

it("does not keep a focus request beyond the click", () => {
  const { hook, props, navigation, tools } = setup();
  act(() => tools().showMissingPrices());
  // The filter applies but the line never renders (a search hides it, say): the request is dropped.
  hook.rerender({ ...props, qualityFilter: "missing_price", collapsedSectionIds: new Set(), rows: [row(section)] });
  hook.rerender({ ...props, qualityFilter: "all_lines", collapsedSectionIds: new Set(), rows: [row(priced), row(section), row(unpriced)] });
  // Later, the member picks « Prix manquant » from the editor's own controls: nothing takes the focus.
  hook.rerender({ ...props, qualityFilter: "missing_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).not.toHaveBeenCalled();
});
