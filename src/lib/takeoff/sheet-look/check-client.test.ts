import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { fetchDrawingChecks, launchDrawingCheck, previewDrawingCheck } from "./check-client";

// What the browser sends for the check of a drawing, the network replaced. Ways it could cost or mislead: the price asked with the words
// that launch, a launch that says something else than what was shown, the list of a large takeoff given up before it comes.

const JOB = "11111111-1111-4111-8111-111111111111", PAGE = "77777777-7777-4777-8777-777777777777", KEY = "99999999-1111-4111-8111-111111111111", INTENT = "66666666-6666-4666-8666-666666666666";
const network = vi.fn<typeof fetch>();
const answers = (data: unknown, status = 200) => network.mockImplementation(async () => new Response(JSON.stringify({ ok: true, data }), { status }));
const sent = () => network.mock.calls.map(([url, init]) => [url, init?.method, init?.body ? JSON.parse(String(init.body)) : null]);
beforeEach(() => { vi.stubGlobal("fetch", network.mockReset()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("asks the price by its own word, and launches exactly what was shown", async () => {
  const url = `/api/takeoff/jobs/${JOB}/drawing-checks`, launch = { vectorPageId: PAGE, intentKey: INTENT, expectedConnectionId: KEY, ceilingEuroCents: 100, lastCheckId: INTENT };
  answers({ connectionId: KEY, estimateEuroCents: 45, ceilingEuroCents: 100, lastCheckId: INTENT });
  await previewDrawingCheck(JOB, PAGE);
  answers({ id: INTENT }, 202);
  expect(await launchDrawingCheck(JOB, launch)).toEqual({ id: INTENT });
  expect(sent()).toEqual([[url, "POST", { action: "preview", vectorPageId: PAGE }], [url, "POST", { action: "launch", ...launch }]]);
});

it("waits for the list of a takeoff that takes a dozen seconds to be read again", async () => {
  const limit = vi.spyOn(AbortSignal, "timeout");
  answers([]);
  expect(await fetchDrawingChecks(JOB)).toEqual([]);
  expect(limit.mock.calls[0][0]).toBeGreaterThanOrEqual(30_000);
});
