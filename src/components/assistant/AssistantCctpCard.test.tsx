import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readAssistantCctpFromPage, suggestAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import type { CctpSuggestion } from "@/lib/assistant/cctp-suggestion";
import type { AssistantCctpReport } from "@/lib/assistant/workflow-contract";

import { AssistantCctpCard } from "./AssistantCctpCard";
import { createCctpCardMemory } from "./cctp-card-memory";

vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({ readAssistantCctpFromPage: vi.fn(), suggestAssistantCctpFromPage: vi.fn() }));

const owner = { userId: "6c1e0000-0000-4000-8000-000000000001", tenantId: "6c1e0000-0000-4000-8000-000000000002" };
const versionId = "6c1e0000-0000-4000-8000-000000000003";
const ids = ["6c1e0000-0000-4000-8000-0000000000a1", "6c1e0000-0000-4000-8000-0000000000a2", "6c1e0000-0000-4000-8000-0000000000a3"];
const lineId = "6c1e0000-0000-4000-8000-0000000000b1";
const citation = { copyId: "6c1e0000-0000-4000-8000-0000000000c1", page: 14, excerpt: "Les réseaux ECS sont calorifugés.", fileName: "CCTP lot 12.pdf" };
const item = (index: number, withCitation = true) => ({
  id: ids[index], prescription: ["Calorifuge des réseaux ECS : 30 mm, classe 3.", "Repérage des réseaux.", "Essais d’étanchéité."][index],
  citation: withCitation ? citation : null,
});
const report = (overrides: Partial<AssistantCctpReport> = {}): AssistantCctpReport =>
  ({ items: [item(0)], nextAfterId: null, canDecide: true, ...overrides });
const suggested = (treatments: [string, number][], preselection: boolean, line: { probability: number } | null = { probability: 0.9 }): CctpSuggestion => ({
  status: "suggested", preselection, note: null,
  treatments: treatments.map(([treatment, probability]) => ({ treatment, probability })) as never,
  line: line && { id: lineId, title: "Calorifuge ECS DN 50", probability: line.probability },
});
/** French percentages are written with a no-break space. */
const spaced = (text: string | null) => text?.replace(/[\u00a0\u202f]/g, " ") ?? "";
const requirementPage = (query: string) => `/dashboard/estimates/${versionId}/source-review/requirements?${query}`;

function renderCard(value: AssistantCctpReport, openReview = vi.fn()) {
  const memory = createCctpCardMemory("card", owner, versionId, value);
  render(<AssistantCctpCard owner={owner} versionId={versionId} memory={memory} openReview={openReview} />);
  return screen.getByRole("article");
}

beforeEach(() => {
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true, data: { status: "none", reason: "Suggestion désactivée." } });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("shows a suggestion at the threshold and links the review with its treatment and candidate line", async () => {
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true,
    data: suggested([["priced", 0.82], ["included", 0.11], ["other_lot", 0.05]], true) });
  const openReview = vi.fn();
  const value = report({ items: [item(0), item(1)] });
  const card = renderCard(value, openReview);

  expect(within(card).getByRole("heading")).toHaveTextContent("Exigence à arbitrer 1 / 2");
  expect(within(card).getByText("« Calorifuge des réseaux ECS : 30 mm, classe 3. »")).toBeVisible();
  const meter = await within(card).findByRole("status", { name: "Traitement suggéré" });
  const rows = within(meter).getAllByRole("term").map((term) => [spaced(term.textContent), term.className.includes("font-semibold")]);
  expect(rows).toEqual([["Chiffré · ligne « Calorifuge ECS DN 50 » (90 %)", true], ["Inclus ailleurs", false], ["Autre lot", false]]);
  expect(within(meter).getAllByRole("definition").map((cell) => spaced(cell.textContent)).filter(Boolean)).toEqual(["82 %", "11 %", "5 %"]);
  expect(suggestAssistantCtppCalls()).toEqual([[owner, versionId, ids[0]]]);

  expect(within(card).getByRole("link", { name: "Arbitrer dans la revue" })).toHaveAttribute("href",
    requirementPage(`requirementId=${ids[0]}&treatment=priced&targetKind=line&targetId=${lineId}`));
  expect(within(card).getByRole("link", { name: "Autre traitement" })).toHaveAttribute("href", requirementPage(`requirementId=${ids[0]}`));
  // The arbitration is the card's one ink action; the citation is its source, which opens the review at its page.
  expect([...card.querySelectorAll("[data-variant='primary']")].map((action) => action.textContent)).toEqual(["Arbitrer dans la revue"]);
  expect(within(card).getByRole("link", { name: "Autre traitement" })).toHaveAttribute("data-variant", "outline");
  expect(within(card).getByText("Source", { selector: "dt" }).nextElementSibling)
    .toContainElement(within(card).getByRole("button", { name: "CCTP lot 12.pdf, p. 14" }));
  await userEvent.click(within(card).getByRole("button", { name: "CCTP lot 12.pdf, p. 14" }));
  expect(openReview).toHaveBeenCalledExactlyOnceWith(value, ids[0]);
});

it("says « À arbitrer » under the threshold and preselects nothing", async () => {
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValue({ ok: true,
    data: suggested([["priced", 0.81], ["included", 0.12], ["excluded", 0.07]], false, { probability: 0.6 }) });
  const card = renderCard(report());
  expect(spaced((await within(card).findByText(/^À arbitrer :/)).textContent)).toBe("À arbitrer : aucune suggestion n’atteint 80 %, rien n’est présélectionné.");
  expect(within(card).getAllByRole("term")[0].className).not.toContain("font-semibold");
  expect(within(card).getByRole("link", { name: "Arbitrer dans la revue" })).toHaveAttribute("href", requirementPage(`requirementId=${ids[0]}`));
});

it("announces the pending request, then says why there is no suggestion, without a citation", async () => {
  let answer!: (value: Awaited<ReturnType<typeof suggestAssistantCctpFromPage>>) => void;
  vi.mocked(suggestAssistantCctpFromPage).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const card = renderCard(report({ items: [item(0, false)] }));
  expect(within(card).getByRole("status")).toHaveTextContent("Recherche d’une suggestion…");
  expect(within(card).getByText("Aucune citation consultable")).toBeVisible();
  expect(within(card).queryByRole("button", { name: /p\. 14/ })).not.toBeInTheDocument();
  answer({ ok: true, data: { status: "none", reason: "Suggestion désactivée." } });
  expect(await within(card).findByText("Suggestion désactivée.")).toBeVisible();
  expect(within(card).queryByRole("status")).not.toBeInTheDocument();
  // Nothing failed: nothing to ask again.
  expect(within(card).queryByRole("button", { name: "Redemander la suggestion" })).not.toBeInTheDocument();
  expect(within(card).getByRole("link", { name: "Arbitrer dans la revue" })).toHaveAttribute("href", requirementPage(`requirementId=${ids[0]}`));
});

it.each([
  ["the request fails", { ok: false, message: "Lecture impossible." }, "Suggestion indisponible : Lecture impossible."],
  ["Decisions fails", { ok: true, data: { status: "none", reason: "Decisions n’a pas répondu.", retry: true } }, "Decisions n’a pas répondu."],
] as const)("asks a failed suggestion again only when the member asks, when %s", async (_case, failure, message) => {
  const user = userEvent.setup();
  vi.mocked(suggestAssistantCctpFromPage).mockResolvedValueOnce(failure as never)
    .mockResolvedValueOnce({ ok: true, data: suggested([["excluded", 0.9]], true, null) });
  const card = renderCard(report());
  expect(await within(card).findByText(message)).toBeVisible();
  expect(suggestAssistantCtppCalls()).toHaveLength(1);
  await user.click(within(card).getByRole("button", { name: "Redemander la suggestion" }));
  expect(await within(card).findByRole("status", { name: "Traitement suggéré" })).toBeVisible();
  expect(within(card).queryByRole("button", { name: "Redemander la suggestion" })).not.toBeInTheDocument();
  expect(suggestAssistantCtppCalls()).toEqual([[owner, versionId, ids[0]], [owner, versionId, ids[0]]]);
});

it("offers no arbitration and asks no suggestion for a member who cannot write the review", () => {
  const card = renderCard(report({ canDecide: false }));
  expect(within(card).queryByRole("link")).not.toBeInTheDocument();
  expect(within(card).getByText("Aucune autre exigence à arbitrer.")).toBeVisible();
  expect(within(card).queryByRole("status")).not.toBeInTheDocument();
  expect(suggestAssistantCctpFromPage).not.toHaveBeenCalled();
});

it("replaces the requirement with the next one, reads the next page once, and says when none is left", async () => {
  const user = userEvent.setup();
  vi.mocked(readAssistantCctpFromPage).mockResolvedValue({ ok: true, data: report({ items: [item(2)] }) });
  const card = renderCard(report({ items: [item(0), item(1)], nextAfterId: ids[1] }));
  const next = within(card).getByRole("button", { name: "Exigence suivante →" });
  expect(within(card).getByRole("heading")).toHaveTextContent("Exigence à arbitrer 1 / 2+");

  await user.click(next);
  expect(within(card).getByRole("heading")).toHaveTextContent("Exigence à arbitrer 2 / 2+");
  expect(within(card).getByText("« Repérage des réseaux. »")).toBeVisible();
  expect(readAssistantCctpFromPage).not.toHaveBeenCalled();
  expect(next).toHaveFocus();

  await user.click(next);
  await waitFor(() => expect(within(card).getByRole("heading")).toHaveTextContent("Exigence à arbitrer 3 / 3"));
  expect(readAssistantCctpFromPage).toHaveBeenCalledExactlyOnceWith(owner, versionId, { apres: ids[1] });
  expect(within(card).getByText("« Essais d’étanchéité. »")).toBeVisible();
  expect(within(card).getByText("Aucune autre exigence à arbitrer.")).toBeVisible();
  expect(within(card).queryByRole("button", { name: "Exigence suivante →" })).not.toBeInTheDocument();
  expect(within(card).getByRole("heading")).toHaveFocus();
  // One suggestion per requirement shown, never for the whole list.
  await waitFor(() => expect(suggestAssistantCtppCalls()).toEqual(ids.map((id) => [owner, versionId, id])));
});

const suggestAssistantCtppCalls = () => vi.mocked(suggestAssistantCctpFromPage).mock.calls;
