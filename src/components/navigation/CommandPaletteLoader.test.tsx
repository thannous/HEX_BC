import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const paletteMountedSpy = vi.hoisted(() => vi.fn());

vi.mock("@/components/navigation/CommandPalette", () => ({
  CommandPalette: function StubCommandPalette() {
    const [open, setOpen] = useState(false);

    useEffect(() => {
      paletteMountedSpy();
      function onKeyDown(event: KeyboardEvent) {
        if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
          setOpen((current) => !current);
        }
      }
      document.addEventListener("keydown", onKeyDown);
      return () => document.removeEventListener("keydown", onKeyDown);
    }, []);

    return open ? <div role="dialog" aria-label="Recherche rapide" /> : null;
  },
}));

import { CommandPaletteLoader } from "@/components/navigation/CommandPaletteLoader";

describe("CommandPaletteLoader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores a keydown event with no key without throwing", () => {
    render(<CommandPaletteLoader />);

    const reportError = vi.fn((event: ErrorEvent) => event.preventDefault());
    window.addEventListener("error", reportError);
    try {
      const event = new Event("keydown", { bubbles: true, cancelable: true });
      expect(document.dispatchEvent(event)).toBe(true);
      expect(reportError).not.toHaveBeenCalled();
      expect(paletteMountedSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("error", reportError);
    }
  });

  it("keeps CommandPalette unmounted until Cmd/Ctrl+K outside text inputs, then opens on first press", async () => {
    render(
      <div>
        <input aria-label="champ" type="text" />
        <CommandPaletteLoader />
      </div>
    );

    expect(paletteMountedSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Recherche rapide" })).not.toBeInTheDocument();

    // Pressing Ctrl+K inside a text input must not activate or mount the palette.
    fireEvent.keyDown(screen.getByLabelText("champ"), { key: "k", ctrlKey: true });
    expect(paletteMountedSpy).not.toHaveBeenCalled();

    // Pressing Ctrl+K on the document activates the lazy chunk and opens on the first press.
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });

    await waitFor(() => {
      expect(paletteMountedSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("dialog", { name: "Recherche rapide" })).toBeInTheDocument();
    });
  });
});
