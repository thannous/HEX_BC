import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { PageHeader } from "./page-header";

vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
afterEach(cleanup);

const trail = [
  { label: "Affaires", href: "/affaires" },
  { label: "Projet fictif", href: "/projet" },
  { label: "Chiffrage V2" },
];

it.each([PageHeader, JourneyPageHeader])("keeps the parent links when the heading names the current page (%s)", (Header) => {
  render(<Header title="Chiffrage V2" breadcrumbs={trail} />);
  expect(screen.getByText("Chiffrage V2")).toBe(screen.getByRole("heading", { level: 1 }));
  const nav = screen.getByRole("navigation", { name: "Fil d'Ariane" });
  const list = within(nav).getByRole("list");
  expect(within(list).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/affaires", "/projet"]);
  expect(nav.querySelector("[aria-current]")).toBeNull();
  expect(nav.querySelector("a.sm\\:hidden")).toHaveAttribute("href", "/projet");
});

it("preserves a distinct current step and omits an empty trail", () => {
  const { rerender } = render(<PageHeader title="Impression" breadcrumbs={trail} />);
  expect(screen.getByText("Chiffrage V2")).toHaveAttribute("aria-current", "page");
  rerender(<PageHeader title="Chiffrage V2" breadcrumbs={trail.slice(-1)} />);
  expect(screen.queryByRole("navigation")).toBeNull();
});
