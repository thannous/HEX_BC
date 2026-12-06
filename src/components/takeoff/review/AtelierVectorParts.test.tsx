import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { WorkspacePanel } from "@/components/workspace";

import { useAtelierPanels } from "../atelier/atelier-layout";
import { ATELIER_TRACE_LOCK, atelierPanelProps } from "./AtelierVectorParts";

// Written with the fix (review of the redrawn workshop): during a pipe trace the settings were held open but their
// heading still offered to fold them and did nothing, and the posts could be opened, their links leaving the plan
// without the trace's guard. On main both controls were disabled while a trace went on.

/** The workshop's start column on a wide screen, with a trace the test starts and ends. */
function Workshop() {
  const { panels } = useAtelierPanels("wide");
  const [tracing, setTracing] = useState(false);
  return <>
    <button type="button" onClick={() => setTracing(!tracing)}>{tracing ? "Annuler le suivi" : "Suivre cette conduite"}</button>
    <WorkspacePanel title="Postes" {...atelierPanelProps("posts", panels, tracing)}><a href="#poste">Lavabo fictif</a></WorkspacePanel>
    <WorkspacePanel title="Réseaux" {...atelierPanelProps("networks", panels, tracing)}>réseaux</WorkspacePanel>
    <WorkspacePanel title="Réglages et preuves" {...atelierPanelProps("settings", panels, tracing)}>Suivi de conduite</WorkspacePanel>
  </>;
}

describe("atelierPanelProps, the workshop's panels during a pipe trace", () => {
  it("keeps the settings open and the posts folded while a trace goes, each heading saying why, then gives them back", async () => {
    const user = userEvent.setup();
    render(<Workshop />);
    const posts = screen.getByRole("button", { name: "Postes" });
    const networks = screen.getByRole("button", { name: "Réseaux" });
    const settings = screen.getByRole("button", { name: "Réglages et preuves" });
    expect(posts).toHaveAttribute("aria-expanded", "true");
    expect(settings).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: "Suivre cette conduite" }));
    expect(settings).toHaveAttribute("aria-expanded", "true");
    expect(posts).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Lavabo fictif" })).toBeNull();
    for (const held of [posts, settings]) {
      expect(held).toHaveAttribute("aria-disabled", "true");
      expect(held).toHaveAccessibleDescription(ATELIER_TRACE_LOCK);
      await user.click(held);
    }
    expect(settings).toHaveAttribute("aria-expanded", "true");
    expect(posts).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Lavabo fictif" })).toBeNull();
    // A panel the trace does not need stays the member's.
    expect(networks).not.toHaveAttribute("aria-disabled");
    await user.click(networks);
    expect(networks).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: "Annuler le suivi" }));
    expect(posts).toHaveAttribute("aria-expanded", "true");
    expect(posts).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("link", { name: "Lavabo fictif" })).toBeVisible();
    expect(settings).toHaveAttribute("aria-expanded", "false");
    await user.click(settings);
    expect(settings).toHaveAttribute("aria-expanded", "true");
  });
});
