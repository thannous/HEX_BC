import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// « Situer sur le plan » in a counted answer's proof. Ways it could mislead, written with it:
// - offered to a member who may not correct the marks, on an answer that already has marks, or on one with nothing counted;
// - a result said before the server answered, or a refusal hidden behind a success;
// - the marks shown left stale after the proposals were written.

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { ItemDetailLocateMarks } from "@/components/takeoff/item-detail/ItemDetailLocateMarks";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ANSWER = "a0000000-0000-4000-8000-000000000001";
const OTHER = "a0000000-0000-4000-8000-000000000002";

const empty = { proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0 };
function marksValue({ canEdit = true, answerId = ANSWER, summary = empty, status = "ready" } = {}) {
  return { status, canEdit, answer: { answerId, jobId: "job", scopePages: [2] }, summary, readAgain: vi.fn() } as unknown as CountMarksContextValue;
}
function show(marks: CountMarksContextValue | null, locatable = true) {
  render(
    <CountMarksContext.Provider value={marks}>
      <ItemDetailLocateMarks projectId={PROJECT} answerId={ANSWER} locatable={locatable} />
    </CountMarksContext.Provider>,
  );
}
function answering(body: unknown, status = 200) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Situer sur le plan", () => {
  it("is offered only to an operator, on the shown counted answer, while it has no mark", () => {
    show(marksValue({ canEdit: false }));
    expect(screen.queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
    cleanup();
    show(marksValue({ summary: { ...empty, removed: 1 } }));
    expect(screen.queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
    cleanup();
    show(marksValue({ answerId: OTHER }));
    expect(screen.queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
    cleanup();
    show(marksValue(), false);
    expect(screen.queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
    cleanup();
    show(marksValue());
    expect(screen.getByRole("button", { name: "Situer sur le plan" })).toBeTruthy();
  });

  it("asks the server, says how many elements it situated and reads the marks again", async () => {
    const fetch = answering({ ok: true, data: { answerId: ANSWER, already: false, located: 1, unlocated: 0, marks: 4, unread: 0 } });
    const marks = marksValue();
    show(marks);
    fireEvent.click(screen.getByRole("button", { name: "Situer sur le plan" }));
    expect((await screen.findByRole("status")).textContent).toBe("4 éléments situés");
    expect(fetch).toHaveBeenCalledWith(`/api/affaires/${PROJECT}/takeoff/count-marks/locate`, expect.objectContaining({
      method: "POST", body: JSON.stringify({ answerId: ANSWER }) }));
    expect(marks.readAgain).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
  });

  it("says when the cited terms are not on the plan", async () => {
    answering({ ok: true, data: { answerId: ANSWER, already: false, located: 0, unlocated: 2, marks: 0, unread: 0 } });
    show(marksValue());
    fireEvent.click(screen.getByRole("button", { name: "Situer sur le plan" }));
    expect((await screen.findByRole("status")).textContent)
      .toBe("Aucun élément situé : les termes cités n’ont pas été trouvés sur le plan");
  });

  it("says when the plan could not be read, apart from terms not found", async () => {
    answering({ ok: true, data: { answerId: ANSWER, already: false, located: 0, unlocated: 2, marks: 0, unread: 1 } });
    show(marksValue());
    fireEvent.click(screen.getByRole("button", { name: "Situer sur le plan" }));
    expect((await screen.findByRole("status")).textContent).toBe("Le plan n’a pas pu être lu pour situer les éléments.");
  });

  it("says a refusal and keeps the button", async () => {
    answering({ ok: false, error: { code: "TAKEOFF_MARKS_FORBIDDEN", message: "Vous ne pouvez pas modifier les repères de cette affaire." } }, 403);
    const marks = marksValue();
    show(marks);
    fireEvent.click(screen.getByRole("button", { name: "Situer sur le plan" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Vous ne pouvez pas modifier les repères de cette affaire.");
    expect(screen.getByRole("button", { name: "Situer sur le plan" })).toBeTruthy();
    expect(marks.readAgain).not.toHaveBeenCalled();
  });
});
