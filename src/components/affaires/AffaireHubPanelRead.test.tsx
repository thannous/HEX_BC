import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AffaireHubPanelPending, useAffaireHubPanel } from "./AffaireHubPanelRead";

// A panel of the affaire page that its first response left out is read when its section opens, through
// /api/affaires/[projectId]/hub/[panel], with the page's own address; a failure stays in the panel and offers a retry.

const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const VERSION = "bbbbbbbb-bbbb-4bbb-8bbb-000000000003";
const TIMELINE = { items: [{ id: VERSION, version_number: 3 }], pagination: { page: 1, totalPages: 1 } };

function Section({ projectId = PROJECT, ...props }: { deferred: boolean; open: boolean; render: object; projectId?: string }) {
  const panel = useAffaireHubPanel({ projectId, panel: "timeline", versionId: VERSION, ...props });
  return (
    <div>
      <p>Lignes du devis</p>
      {props.open && panel.state.status === "loaded" ? <p>Versions lues : {panel.state.data.items.length}</p> : null}
      {props.open && panel.state.status === "server" ? <p>Versions du serveur</p> : null}
      <AffaireHubPanelPending state={panel.state} onRetry={panel.retry}
        loading="Chargement de l’historique des versions…" failure="Impossible de charger l’historique des versions" />
    </div>
  );
}

const reads: string[] = [];
const signals: AbortSignal[] = [];
let answers: Array<() => Response | Promise<Response>> = [];
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  reads.length = 0;
  answers = [];
  // The page's address carries the panel's query.
  window.history.replaceState(null, "", `/dashboard/affaires/${PROJECT}?view=estimate&timelinePage=2`);
  signals.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    reads.push(String(input));
    signals.push(init!.signal!);
    const answer = answers.shift();
    if (!answer) throw new Error("Unexpected read");
    return answer();
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a panel read when its section opens", () => {
  it("reads nothing while its section is closed, then once with the page's address", async () => {
    const server = {};
    answers.push(json(200, { ok: true, data: TIMELINE }));
    const { rerender } = render(<Section deferred open={false} render={server} />);
    expect(reads).toEqual([]);

    rerender(<Section deferred open render={server} />);
    expect(screen.getByRole("status")).toHaveTextContent("Chargement de l’historique des versions…");
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();
    expect(reads).toEqual([`/api/affaires/${PROJECT}/hub/timeline?view=estimate&timelinePage=2`]);

    // Closing and opening the section again shows what was read.
    rerender(<Section deferred open={false} render={server} />);
    rerender(<Section deferred open render={server} />);
    expect(screen.getByText("Versions lues : 1")).toBeInTheDocument();
    expect(reads).toHaveLength(1);
  });

  it("keeps a failure in its panel, with the server's reason and a retry that reads again", async () => {
    const server = {};
    answers.push(json(409, { ok: false, error: { message: "La version courante de l’affaire a changé. Rechargez la page." } }));
    answers.push(json(200, { ok: true, data: TIMELINE }));
    render(<Section deferred open render={server} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Impossible de charger l’historique des versions");
    expect(alert).toHaveTextContent("La version courante de l’affaire a changé. Rechargez la page.");
    expect(screen.getByText("Lignes du devis")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();
    expect(reads).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reads again after a new render of the page, keeping what it showed until the new answer", async () => {
    let answer!: (response: Response) => void;
    answers.push(json(200, { ok: true, data: TIMELINE }));
    answers.push(() => new Promise<Response>((resolve) => { answer = resolve; }));
    answers.push(json(500, { ok: false, error: { message: "Service indisponible." } }));
    const { rerender } = render(<Section deferred open render={{}} />);
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();

    rerender(<Section deferred open render={{}} />);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    // The section stays as it was while it reads again: no loading line, nothing unmounted.
    expect(screen.getByText("Versions lues : 1")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    answer(json(200, { ok: true, data: { ...TIMELINE, items: [...TIMELINE.items, { id: "v2", version_number: 2 }] } })());
    expect(await screen.findByText("Versions lues : 2")).toBeInTheDocument();

    // A failed read again keeps the data and offers the retry.
    rerender(<Section deferred open render={{}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Service indisponible.");
    expect(screen.getByText("Versions lues : 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("clears what it showed when a read is refused, and keeps it when the network fails", async () => {
    answers.push(json(200, { ok: true, data: TIMELINE }));
    answers.push(() => Promise.reject(new TypeError("Failed to fetch")));
    answers.push(json(404, { ok: false, error: { message: "Affaire introuvable." } }));
    const { rerender } = render(<Section deferred open render={{}} />);
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();

    // The network says nothing of the member's access: the versions stay, under the retry.
    rerender(<Section deferred open render={{}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch");
    expect(screen.getByText("Versions lues : 1")).toBeInTheDocument();

    // The route refuses the member this affaire (access removed, affaire archived): nothing of it stays on screen.
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Affaire introuvable.");
    expect(screen.queryByText("Versions lues : 1")).not.toBeInTheDocument();
    expect(reads).toHaveLength(3);
  });

  it("never shows one affaire's panel under another while the other's read is pending", async () => {
    const OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
    answers.push(json(200, { ok: true, data: TIMELINE }));
    answers.push(() => new Promise<Response>(() => {}));
    const server = {};
    const { rerender } = render(<Section deferred open render={server} />);
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();

    rerender(<Section deferred open render={server} projectId={OTHER} />);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    expect(screen.getByRole("status")).toHaveTextContent("Chargement de l’historique des versions…");
    expect(screen.queryByText("Versions lues : 1")).not.toBeInTheDocument();
  });

  it("aborts a read whose section closes or whose affaire changes, and never shows its answer", async () => {
    const held: Array<(response: Response) => void> = [];
    const hold = () => new Promise<Response>((resolve) => { held.push(resolve); });
    answers.push(hold, hold, json(200, { ok: true, data: { ...TIMELINE, items: [] } }), hold);
    const server = {};
    const { rerender, unmount } = render(<Section deferred open render={server} />);
    await vi.waitFor(() => expect(reads).toHaveLength(1));

    rerender(<Section deferred open render={server} projectId="aaaaaaaa-aaaa-4aaa-8aaa-000000000002" />);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    expect(signals[0].aborted).toBe(true);
    expect(reads[1]).toContain("/api/affaires/aaaaaaaa-aaaa-4aaa-8aaa-000000000002/hub/timeline?");
    // The first affaire's late answer is not shown on the second one.
    held[0](json(200, { ok: true, data: TIMELINE })());
    rerender(<Section deferred open={false} render={server} projectId="aaaaaaaa-aaaa-4aaa-8aaa-000000000002" />);
    expect(signals[1].aborted).toBe(true);
    rerender(<Section deferred open render={server} projectId="aaaaaaaa-aaaa-4aaa-8aaa-000000000002" />);
    expect(await screen.findByText("Versions lues : 0")).toBeInTheDocument();
    expect(screen.queryByText("Versions lues : 1")).not.toBeInTheDocument();

    rerender(<Section deferred open render={{}} projectId="aaaaaaaa-aaaa-4aaa-8aaa-000000000002" />);
    unmount();
    expect(signals.at(-1)?.aborted).toBe(true);
  });

  it("reads nothing for a panel the first response carried", () => {
    render(<Section deferred={false} open render={{}} />);
    expect(screen.getByText("Versions du serveur")).toBeInTheDocument();
    expect(reads).toEqual([]);
  });
});
