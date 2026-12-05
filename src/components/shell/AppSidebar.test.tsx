import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));

import { buildNavGroups } from "@/lib/navigation/build-nav-groups";

import { AppSidebar } from "./AppSidebar";

const PROJECT = "0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";

function renderSidebar(pathname: string) {
  const groups = buildNavGroups({ pathname, role: "admin", uiMode: "expert", featureFlags: { takeoffEnabled: true } });
  const group = groups.find(candidate => candidate.key === "affaires")!;
  render(<AppSidebar group={group} pathname={pathname} tenantName="Organisation fictive" />);
  return screen.getByRole("navigation", { name: "Pages Affaires" });
}

describe("AppSidebar", () => {
  it("names each page by its label and describes it by its line", () => {
    const pages = renderSidebar("/dashboard/estimates/list");
    const estimates = within(pages).getByRole("link", { name: "Chiffrages" });
    expect(estimates).toHaveAccessibleDescription("Devis et versions");
    expect(estimates).toHaveAttribute("aria-current", "page");
    expect(within(pages).getByRole("link", { name: "Affaires" })).not.toHaveAttribute("aria-current");
  });

  it("leads Métrés to the open affaire's takeoff", () => {
    const pages = renderSidebar(`/dashboard/affaires/${PROJECT}/plans`);
    const takeoff = within(pages).getByRole("link", { name: "Métrés" });
    expect(takeoff).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}/takeoff`);
    expect(takeoff).toHaveAttribute("aria-current", "page");
  });

  it("names the space and the organisation without repeating the rail's links", () => {
    const pages = renderSidebar("/dashboard/affaires");
    expect(screen.getByText("Organisation fictive")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(within(pages).getAllByRole("link").length);
  });
});
