import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";

import { EstimateTimeline } from "@/components/estimates/EstimateTimeline";
import type { EstimateProjectVersionTimelineItem } from "@/lib/estimates/version-list-server";

it("shows both euro versions and their HT difference against the previous non-zero amount", () => {
  const previous: EstimateProjectVersionTimelineItem = {
    id: "previous", project_id: "project", version_number: 1, title: "Première proposition", status: "draft",
    created_at: "2026-01-02", updated_at: "2026-01-02", author_name: null, parent_version_id: null, variant_label: null,
    currency: "EUR", total_ht_cents: 50520, total_ttc_cents: 60624,
  };
  const current = { ...previous, id: "current", version_number: 2, title: "Nouveau tarif", total_ht_cents: 56520, total_ttc_cents: 67824 };
  render(<EstimateTimeline currentVersionId={current.id} versions={[current, previous]} inVersionCurrency
    pagination={{ page: 1, page_size: 10, total_count: 2, total_pages: 1, has_prev: false, has_next: false }} />);

  function amounts(entry: HTMLElement) {
    const labels = within(entry);
    const following = (label: string) => {
      const value = labels.getByText(label, { exact: true }).nextElementSibling;
      if (!(value instanceof HTMLElement)) throw new Error(`Missing value for ${label}`);
      return value;
    };
    expect(labels.queryByText("Total TTC")).not.toBeInTheDocument();
    return { ht: following("Total HT :") };
  }
  const updated = amounts(screen.getByRole("link", { current: "page" }));
  expect(updated.ht).toHaveTextContent(/^565,20 €$/);
  expect(within(screen.getByRole("link", { current: "page" })).getByText("+60,00 €")).toBeVisible();
  expect(screen.queryByText("678,24 €")).not.toBeInTheDocument();
  const original = amounts(screen.getByRole("link", { name: /Première proposition/ }));
  expect(original.ht).toHaveTextContent(/^505,20 €$/);
  expect(screen.queryByText("606,24 €")).not.toBeInTheDocument();
});
