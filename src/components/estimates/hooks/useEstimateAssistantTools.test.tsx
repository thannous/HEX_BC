import { act, render, renderHook } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredEstimateTools } from "@/components/assistant/dock-context";
import { EstimateLineFocusContext, EstimateLinesToPriceContext, type LineFocus, type LinesToPrice } from "@/components/estimates/editor/estimate-line-focus-context";
import { getParentKey } from "@/lib/estimates/editor-item-tree";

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
// The whole draft by parent, in display order, whatever filter or search the editor applies.
const itemsByParent = new Map([[getParentKey(null), [priced, section]], [getParentKey(section.id), [unpriced]]]);

function setup(initial: Partial<Props> = {}, assistantEnabled = true) {
  let tools: RegisteredEstimateTools | null = null;
  const lineFocus = createRef<LineFocus>();
  const linesToPrice = createRef<LinesToPrice>();
  const dock = { registerEstimateTools: (value: RegisteredEstimateTools) => { tools = value; return () => { tools = null; }; } };
  const wrapper = ({ children: content }: { children: ReactNode }) => (
    <EstimateLineFocusContext value={lineFocus}>
      <EstimateLinesToPriceContext value={linesToPrice}>
        <AssistantDockContext.Provider value={assistantEnabled ? dock as never : null}>{content}</AssistantDockContext.Provider>
      </EstimateLinesToPriceContext>
    </EstimateLineFocusContext>
  );
  const navigation = { selectCell: vi.fn(), getSelectedRowId: () => null, focusActiveCell: vi.fn() };
  const onQualityFilterChange = vi.fn();
  const expandSection = vi.fn();
  const onSearchChange = vi.fn();
  const props: Props = {
    versionId: "version-1", rows: [row(priced), row(section)], itemByClientKey, itemById,
    qualityFlagsByItemId: { [unpriced.id]: ["missing_price"] }, missingPrices: 1, qualityFilter: "all_lines", onQualityFilterChange,
    isReadOnly: false, navigation, isComparable: () => true, compareSuppliers: vi.fn(),
    itemsByParent, collapsedSectionIds: new Set([section.id]), expandSection, quickFilteredItems: items, onSearchChange, ...initial,
  };
  const hook = renderHook((next: Props) => useEstimateAssistantTools(next), { initialProps: props, wrapper });
  return { hook, props, lineFocus, linesToPrice, navigation, onQualityFilterChange, expandSection, onSearchChange, tools: () => tools! };
}

it("opens the collapsed section of the first line without a price, filters the grid and focuses that line", () => {
  const { hook, props, navigation, onQualityFilterChange, expandSection, tools } = setup();
  act(() => tools().showMissingPrices());
  expect(expandSection).toHaveBeenCalledWith(section.id);
  expect(onQualityFilterChange).toHaveBeenCalledWith("to_price");
  expect(navigation.selectCell).not.toHaveBeenCalled();

  // The editor applies the filter and opens the section: the line is rendered.
  hook.rerender({ ...props, qualityFilter: "to_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).toHaveBeenCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: true });
});

it("applies the filter and focuses the line while another quality filter hides it", () => {
  const { hook, props, navigation, onQualityFilterChange, tools } = setup({ qualityFilter: "missing_quantity", rows: [] });
  act(() => tools().showMissingPrices());
  expect(onQualityFilterChange).toHaveBeenCalledWith("to_price");
  hook.rerender({ ...props, qualityFilter: "to_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).toHaveBeenCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: true });
});

it("applies the filter under a search that hides the line, and keeps no focus request beyond the click", () => {
  const { hook, props, navigation, onQualityFilterChange, tools } = setup({ rows: [row(priced)] });
  act(() => tools().showMissingPrices());
  expect(onQualityFilterChange).toHaveBeenCalledWith("to_price");
  // The filter applies but the member's search still hides the line: the request is dropped, the search kept.
  hook.rerender({ ...props, qualityFilter: "to_price", collapsedSectionIds: new Set(), rows: [row(section)] });
  hook.rerender({ ...props, qualityFilter: "all_lines", collapsedSectionIds: new Set(), rows: [row(priced), row(section), row(unpriced)] });
  // Later, the member picks « Lignes à chiffrer » from the editor's own controls: nothing takes the focus.
  hook.rerender({ ...props, qualityFilter: "to_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).not.toHaveBeenCalled();
});

// TI-746: the chip counts the « Non chiffrée » lines with the missing prices, and shows the first in the grid's order.
it("counts a « Non chiffrée » line among the lines to price and shows it first, in the grid's order", () => {
  const notPriced = { ...priced, pricing_status: "not_priced" } as Item;
  const { hook, props, navigation, onQualityFilterChange, expandSection, tools } = setup({
    itemById: new Map([[notPriced.id, notPriced], [section.id, section], [unpriced.id, unpriced]]),
    itemsByParent: new Map([[getParentKey(null), [notPriced, section]], [getParentKey(section.id), [unpriced]]]),
  });
  expect(tools().missingPrices).toBe(2);
  act(() => tools().showMissingPrices());
  expect(onQualityFilterChange).toHaveBeenCalledWith("to_price");
  expect(expandSection).not.toHaveBeenCalled();
  hook.rerender({ ...props, qualityFilter: "to_price", rows: [row(notPriced), row(section)] });
  expect(navigation.selectCell).toHaveBeenCalledWith({ rowId: `key-${notPriced.id}`, columnKey: "quantity" }, { focus: true });
});

// TI-746, review 1 (finding 5): a line shown for an answer is selected without taking the keyboard from the chatbox.
it("selects a line without moving the focus when asked so, and focuses it otherwise", () => {
  const { hook, props, navigation, lineFocus, tools } = setup({ rows: [row(priced), row(section), row(unpriced)], collapsedSectionIds: new Set() });
  act(() => { lineFocus.current?.(priced.id, { focus: false }); });
  expect(navigation.selectCell).toHaveBeenLastCalledWith({ rowId: `key-${priced.id}`, columnKey: "quantity" }, { focus: false });
  hook.rerender({ ...props, navigation: { ...navigation, getSelectedRowId: () => `key-${priced.id}` } });
  act(() => { lineFocus.current?.(priced.id, { focus: false }); });
  expect(navigation.focusActiveCell).not.toHaveBeenCalled();
  act(() => { tools().showLine!(unpriced.id); });
  expect(navigation.selectCell).toHaveBeenLastCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: true });
});

// TI-746, review 1 (finding 17): the round's « Lignes à chiffrer » stays on for a line it already shows.
it("keeps « Lignes à chiffrer » to show a line to price that is not rendered yet", () => {
  const { hook, props, onQualityFilterChange, navigation, lineFocus } = setup({ qualityFilter: "to_price", rows: [], collapsedSectionIds: new Set() });
  act(() => { lineFocus.current?.(unpriced.id, { focus: false }); });
  expect(onQualityFilterChange).not.toHaveBeenCalled();
  hook.rerender({ ...props, rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).toHaveBeenLastCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: false });
  // A line the filter hides still lifts it.
  act(() => { lineFocus.current?.(priced.id, { focus: false }); });
  expect(onQualityFilterChange).toHaveBeenCalledWith("all_lines");
});

it("applies « Lignes à chiffrer » for the round without moving the focus", () => {
  const { hook, props, navigation, onQualityFilterChange, linesToPrice } = setup({ collapsedSectionIds: new Set(), rows: [row(priced), row(section), row(unpriced)] });
  act(() => linesToPrice.current?.({ focus: false }));
  expect(onQualityFilterChange).toHaveBeenCalledWith("to_price");
  hook.rerender({ ...props, qualityFilter: "to_price", collapsedSectionIds: new Set(), rows: [row(section), row(unpriced)] });
  expect(navigation.selectCell).toHaveBeenLastCalledWith({ rowId: `key-${unpriced.id}`, columnKey: "quantity" }, { focus: false });
});

it("declares the blockers of the send check the editor read, and withdraws the chip once there is none", () => {
  const { hook, props, tools } = setup({ sendBlockers: { count: 2 } });
  expect(tools().sendBlockers).toEqual({ count: 2 });
  hook.rerender({ ...props, sendBlockers: { count: null } });
  expect(tools().sendBlockers).toEqual({ count: null });
  hook.rerender({ ...props, sendBlockers: null });
  expect(tools().sendBlockers).toBeNull();
});

describe("a line named by the chatbox", () => {
  const focused = (item: Item) => [{ rowId: `key-${item.id}`, columnKey: "quantity" }, { focus: true }];

  it("opens its collapsed section and focuses it once rendered", () => {
    const { hook, props, navigation, expandSection, onQualityFilterChange, onSearchChange, tools } = setup();
    act(() => { expect(tools().showLine!(unpriced.id)).toBe(true); });
    expect(expandSection).toHaveBeenCalledWith(section.id);
    hook.rerender({ ...props, collapsedSectionIds: new Set(), rows: [row(priced), row(section), row(unpriced)] });
    expect(navigation.selectCell).toHaveBeenCalledWith(...focused(unpriced));
    expect(onQualityFilterChange).not.toHaveBeenCalled();
    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("lifts the quality filter that hides it, then focuses it", () => {
    const { hook, props, navigation, onQualityFilterChange, onSearchChange, tools } = setup({ qualityFilter: "missing_price", rows: [row(section), row(unpriced)] });
    act(() => { tools().showLine!(priced.id); });
    expect(onQualityFilterChange).toHaveBeenCalledWith("all_lines");
    expect(onSearchChange).not.toHaveBeenCalled();
    hook.rerender({ ...props, qualityFilter: "all_lines", rows: [row(priced), row(section), row(unpriced)] });
    expect(navigation.selectCell).toHaveBeenCalledWith(...focused(priced));
  });

  it("clears the search that hides it, then focuses it", () => {
    const { hook, props, navigation, onQualityFilterChange, onSearchChange, tools } = setup({ rows: [row(section)], quickFilteredItems: [section] });
    act(() => { tools().showLine!(priced.id); });
    expect(onSearchChange).toHaveBeenCalledWith("");
    expect(onQualityFilterChange).not.toHaveBeenCalled();
    hook.rerender({ ...props, quickFilteredItems: items, rows: [row(priced), row(section)] });
    expect(navigation.selectCell).toHaveBeenCalledWith(...focused(priced));
  });
});

it("lets the editor focus a line with the assistant disabled and withdraws the callback when its grid unmounts", () => {
  const { hook, lineFocus, navigation } = setup({ rows: [row(priced)] }, false);

  act(() => { lineFocus.current?.(priced.id); });
  expect(navigation.selectCell).toHaveBeenCalledWith(
    { rowId: `key-${priced.id}`, columnKey: "quantity" }, { focus: true }
  );

  hook.unmount();
  expect(lineFocus.current).toBeNull();
});

it("focuses a read-only estimate row when the visible grid name is translated", () => {
  const { getByRole } = render(<div role="grid" aria-label="Estimate lines" data-estimate-grid="">
    <div role="row" data-estimate-item-id={priced.id}>Copper pipe</div>
  </div>);
  const { lineFocus } = setup({ rows: [row(priced)], isReadOnly: true });
  act(() => { expect(lineFocus.current?.(priced.id)).toBe(true); });
  expect(getByRole("row")).toHaveFocus();
});
