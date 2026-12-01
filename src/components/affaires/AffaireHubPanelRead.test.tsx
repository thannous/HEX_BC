import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AffaireHubPanelPending, useAffaireHubPanel } from "./AffaireHubPanelRead";

// A panel of the affaire page that its first response left out is read when its section opens, through
// /api/affaires/[projectId]/hub/[panel], with the page's own address; a failure stays in the panel and offers a retry.

const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const VERSION = "bbbbbbbb-bbbb-4bbb-8bbb-000000000003";
const TIMELINE = { items: [{ id: VERSION, version_number: 3 }], pagination: { page: 1, totalPages: 1 } };

function Section(props: { deferred: boolean; open: boolean; render: object }) {
  const panel = useAffaireHubPanel({ projectId: PROJECT, panel: "timeline", versionId: VERSION, ...props });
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
let answers: Array<() => Response> = [];
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  reads.length = 0;
  answers = [];
  // The page's address carries the panel's filters and, after a former read, a stale version.
  window.history.replaceState(null, "", `/dashboard/affaires/${PROJECT}?view=estimate&timelinePage=2&versionId=stale`);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    reads.push(String(input));
    const answer = answers.shift();
    if (!answer) throw new Error("Unexpected read");
    return answer();
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a panel read when its section opens", () => {
  it("reads nothing while its section is closed, then once with the page's address and the version it shows", async () => {
    const server = {};
    answers.push(json(200, { ok: true, data: TIMELINE }));
    const { rerender } = render(<Section deferred open={false} render={server} />);
    expect(reads).toEqual([]);

    rerender(<Section deferred open render={server} />);
    expect(screen.getByRole("status")).toHaveTextContent("Chargement de l’historique des versions…");
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();
    expect(reads).toEqual([`/api/affaires/${PROJECT}/hub/timeline?view=estimate&timelinePage=2&versionId=${VERSION}`]);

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

  it("reads again after a new render of the page, as a reload would", async () => {
    answers.push(json(200, { ok: true, data: TIMELINE }));
    answers.push(json(200, { ok: true, data: { ...TIMELINE, items: [...TIMELINE.items, { id: "v2", version_number: 2 }] } }));
    const { rerender } = render(<Section deferred open render={{}} />);
    expect(await screen.findByText("Versions lues : 1")).toBeInTheDocument();

    rerender(<Section deferred open render={{}} />);
    expect(await screen.findByText("Versions lues : 2")).toBeInTheDocument();
    expect(reads).toHaveLength(2);
  });

  it("reads nothing for a panel the first response carried", () => {
    render(<Section deferred={false} open render={{}} />);
    expect(screen.getByText("Versions du serveur")).toBeInTheDocument();
    expect(reads).toEqual([]);
  });
});
