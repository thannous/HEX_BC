import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCountSymbolTools, type VisibleCountSheet } from "@/components/takeoff/count-marks/useCountSymbolTools";
import { useSurfaceProposalTools, type ShownSurface } from "@/components/takeoff/review/useSurfaceProposalTools";
import {
  TakeoffBrowserToolsEnabledContext,
  TakeoffToolViewContext,
  type TakeoffToolViewStore,
} from "@/components/takeoff/takeoff-tool-view";
import { desktopReadTools, registerDesktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { DesktopAgentConnection } from "./DesktopAgentConnection";
import { writeDesktopMessage } from "@/lib/webmcp/desktop-files";

const route = vi.hoisted(() => ({ path: "/plans" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));
afterEach(() => {
  route.path = "/plans";
  cleanup();
  vi.unstubAllGlobals();
});

it("discards a first opening requested from another page while the dialog module was loading", () => {
  render(<DesktopAgentConnection scope="tenant/personne" initialPage={window.location.href + "?sheet=ancienne"} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
  expect(screen.getByLabelText("Code d’appairage")).toBeVisible();
});

it("allows pairing on the next page while the old directory picker is still pending", async () => {
  let dismiss!: () => void;
  const picker = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        dismiss = () => reject(new DOMException("Cancelled", "AbortError"));
      }),
  );
  vi.stubGlobal("showDirectoryPicker", picker);
  const view = render(<DesktopAgentConnection scope="tenant/personne" />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
  const enterCode = () =>
    fireEvent.change(screen.getByLabelText("Code d’appairage"), { target: { value: "ARMY-12345" } });
  const authorize = () => screen.getByRole("button", { name: "Autoriser la lecture de cet écran" });
  open();
  enterCode();
  fireEvent.click(authorize());
  expect(authorize()).toBeDisabled();
  route.path = "/devis";
  view.rerender(<DesktopAgentConnection scope="tenant/personne" />);
  open();
  enterCode();
  expect(authorize()).toBeEnabled();
  await act(async () => dismiss());
  expect(authorize()).toBeEnabled();
});

it("closes a pairing when a different sheet registers the same tool during an outstanding read", async () => {
  const session = "fiche-test-lecture-1234567",
    code = "1234567890",
    id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const files = new Map([
    ["mergeone-session.json", JSON.stringify({ protocol: 2, session, code, expires: Date.now() + 60_000 })],
  ]);
  const picker = vi.fn(async () => ({
    async getFileHandle(name: string) {
      return {
        async getFile() {
          return { size: files.get(name)?.length ?? 0, text: async () => files.get(name) };
        },
        async createWritable() {
          return {
            write: async (data: string) => {
              files.set(name, data);
              if (name.startsWith("mergeone-claim-")) {
                const { client } = JSON.parse(data);
                files.set("mergeone-owner.json", JSON.stringify({ session, client }));
                files.set(
                  "mergeone-request.json",
                  JSON.stringify({ id, session, client, method: "call", name: "metre", input: {} }),
                );
              }
            },
            close: async () => {},
            abort: async () => {},
          };
        },
      };
    },
  }));
  vi.stubGlobal("showDirectoryPicker", picker);
  let release!: () => void;
  const measure = vi.fn(
    () =>
      new Promise<object>((resolve) => {
        release = () => resolve({ page: 1 });
      }),
  );
  const first: WebMcpTool = {
    name: "metre",
    description: "Feuille",
    inputSchema: {},
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: measure,
  };
  const second = { ...first, execute: vi.fn(async () => ({ page: 2 })) };
  const unmountFirst = registerDesktopReadTools([first]);
  let unmountSecond = () => {};
  try {
    render(<DesktopAgentConnection scope="tenant/personne" />);
    fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
    fireEvent.change(screen.getByLabelText("Code d’appairage"), { target: { value: code } });
    fireEvent.click(screen.getByRole("button", { name: "Autoriser la lecture de cet écran" }));
    await waitFor(() => expect(measure).toHaveBeenCalledOnce());
    unmountFirst();
    unmountSecond = registerDesktopReadTools([second]);
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole("button", { name: "Agent du poste" })).toBeVisible());
    expect(second.execute).not.toHaveBeenCalled();
    expect(files.has("mergeone-reply.json")).toBe(false);
  } finally {
    unmountFirst();
    unmountSecond();
  }
});

it("aborts the unpublished file if a sheet is revoked during write", async () => {
  let revoked = false;
  const file = {
    write: vi.fn(async () => {
      revoked = true;
    }),
    close: vi.fn(),
    abort: vi.fn(async () => {}),
  };
  const dir = {
    getFileHandle: async () => ({ createWritable: async () => file }),
  } as unknown as FileSystemDirectoryHandle;
  await writeDesktopMessage(dir, "mergeone-reply.json", { page: "A" }, () => revoked);
  expect(file.write).toHaveBeenCalledOnce();
  expect(file.abort).toHaveBeenCalledOnce();
  expect(file.close).not.toHaveBeenCalled();
});

it("lists read tools and non-persisting draft proposal tools separately while excluding other write tools", () => {
  const readTool: WebMcpTool = {
    name: "lire_feuille_pieces",
    description: "Lit la feuille",
    inputSchema: {},
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const proposalTool: WebMcpTool = {
    name: "proposer_contour_piece",
    description: "Propose un contour",
    inputSchema: {},
    annotations: { desktopProposalHint: true, untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const blockedWriteTool: WebMcpTool = {
    name: "ecrire_devis",
    description: "Écriture bloquée",
    inputSchema: {},
    annotations: { untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const release = registerDesktopReadTools([readTool, proposalTool, blockedWriteTool]);
  try {
    render(<DesktopAgentConnection scope="tenant/personne" />);
    fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
    expect(screen.getByText(/Outils de lecture partagés pour cet écran · lire_feuille_pieces\./)).toBeVisible();
    expect(
      screen.getByText(/Propositions en brouillon \(validation manuelle à l’écran requise\) · proposer_contour_piece\./),
    ).toBeVisible();
    expect(screen.queryByText(/ecrire_devis/)).toBeNull();
  } finally {
    release();
  }
});

const shownSurface: ShownSurface = {
  jobId: "11111111-1111-4111-8111-111111111111",
  id: "22222222-2222-4222-8222-222222222222",
  pageId: "33333333-3333-4333-8333-333333333333",
  sourcePage: 1,
  name: "A1.2-dalle-fictive.pdf",
  revision: "A",
  gross: 40,
  net: 36,
  hasDraft: false,
  blockedBy: null,
  propose: vi.fn(async () => ({})),
  applyAssistantProposal: vi.fn(() => false),
};
const countSheet: VisibleCountSheet = {
  projectId: "44444444-4444-4444-8444-444444444444",
  itemId: "55555555-5555-4555-8555-555555555555",
  answerId: "66666666-6666-4666-8666-666666666666",
  page: 1,
  planName: "E2.1-eclairage-fictif.pdf",
  example: null,
  frame: vi.fn(() => true as const),
};

function TakeoffProposalHooks() {
  useSurfaceProposalTools(shownSurface);
  useCountSymbolTools(true, countSheet, true);
  return null;
}

it("shares the surface deduction and symbol count tools with the desktop agent when browser WebMCP is disabled", () => {
  const takeoffNames = ["lire_surface_metre", "proposer_deduction_metre", "lire_feuille_comptage", "proposer_reperes_metre"];
  const page = (withHooks: boolean) => (
    <TakeoffToolViewContext.Provider value={{} as TakeoffToolViewStore}>
      <TakeoffBrowserToolsEnabledContext.Provider value={false}>
        {withHooks && <TakeoffProposalHooks />}
        <DesktopAgentConnection scope="tenant/personne" />
      </TakeoffBrowserToolsEnabledContext.Provider>
    </TakeoffToolViewContext.Provider>
  );
  const view = render(page(true));
  expect(desktopReadTools().map((t) => t.name)).toEqual(expect.arrayContaining(takeoffNames));
  fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
  const readLine = screen.getByText(/Outils de lecture partagés pour cet écran ·/);
  expect(readLine).toBeVisible();
  expect(readLine).toHaveTextContent(/lire_surface_metre/);
  expect(readLine).toHaveTextContent(/lire_feuille_comptage/);
  expect(readLine).not.toHaveTextContent(/proposer_/);
  const proposals = screen.getByText(/Propositions en brouillon \(validation manuelle à l’écran requise\) ·/);
  expect(proposals).toBeVisible();
  expect(proposals).toHaveTextContent(/proposer_deduction_metre/);
  expect(proposals).toHaveTextContent(/proposer_reperes_metre/);
  expect(proposals).not.toHaveTextContent(/lire_/);
  const authorize = screen.getByRole("button", { name: "Autoriser la lecture de cet écran" });
  expect(authorize).toHaveAttribute("aria-describedby", proposals.id);
  expect(authorize).toHaveAccessibleDescription(proposals.textContent ?? "");

  view.rerender(page(false));
  for (const name of takeoffNames) expect(desktopReadTools().map((t) => t.name)).not.toContain(name);
});
