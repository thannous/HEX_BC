import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

import { TakeoffAssumeControls } from "./TakeoffAssumeControls";
import { useTakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

const readPayment = vi.hoisted(() => vi.fn());
const assume = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({
  readTakeoffPaymentOptionsAction: readPayment, assumeTakeoffLaunchRequestAction: assume,
}));

const AFFAIRE_A = "ab100000-0000-4000-8000-000000000001";
const AFFAIRE_B = "ab100000-0000-4000-8000-000000000002";
const MEMBER = "ab100000-0000-4000-8000-000000000003";
const TENANT = "ab100000-0000-4000-8000-000000000004";
const NEXT_KEY = "ab100000-0000-4000-8000-000000000005";
const OTHER_MEMBER = "ab100000-0000-4000-8000-000000000006";
const OTHER_TENANT = "ab100000-0000-4000-8000-000000000007";
const STORAGE_KEY = `mergeone:takeoff:ai-request-settings:v1:${JSON.stringify([TENANT, MEMBER])}`;
const SELECTED = { source: "personal_api_key", preferences: { model: "gpt-6.2-sol", reasoningEffort: "high" } } as const;
const CURRENT_OPTIONS = { source: "personal_api_key", model: "gpt-6.2-sol", effort: "high",
  expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500 };

function PaymentSession({ userId = MEMBER, tenantId = TENANT, children }: PropsWithChildren<{ userId?: string; tenantId?: string }>) {
  const profile: UserProfile = { id: userId, full_name: "Camille Fictive", phone: null, job_title: null, work_email: null,
    role: "buyer", ui_mode: "expert", tenant_id: tenantId, tenant_role: "engineer" };
  return <UserProvider initialUserEmail="camille@example.test" initialProfile={profile} aiDefaultSource="chatgpt_plan">{children}</UserProvider>;
}

function open(projectId = AFFAIRE_A, request: string | null = "preparation", userId = MEMBER, tenantId = TENANT, explicitRequired = false) {
  return renderHook(({ project, dialog }) => useTakeoffPaymentSettings(project, dialog, explicitRequired), {
    wrapper: ({ children }) => <PaymentSession userId={userId} tenantId={tenantId}>{children}</PaymentSession>,
    initialProps: { project: projectId, dialog: request },
  });
}

async function choose() {
  const view = open();
  await waitFor(() => expect(view.result.current.data).toBeTruthy());
  act(() => view.result.current.setValue(SELECTED));
  expect(view.result.current.choice).toEqual(CURRENT_OPTIONS);
  return view;
}

beforeEach(() => {
  localStorage.clear();
  readPayment.mockReset().mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
  assume.mockReset().mockResolvedValue({ ok: true, data: {} });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("reads once for a Strict Mode opening, then reads afresh on a live reload and a real reopening", async () => {
  const view = renderHook(() => useTakeoffPaymentSettings(AFFAIRE_A, "preview"), {
    wrapper: PaymentSession, reactStrictMode: true,
  });
  const request = { projectId: AFFAIRE_A, viewer: { tenantId: TENANT, userId: MEMBER } };
  await waitFor(() => expect(view.result.current.data).toBeTruthy());
  expect(readPayment.mock.calls).toEqual([[request]]);

  act(() => view.result.current.reload({ live: true }));
  await waitFor(() => expect(view.result.current.data).toBeTruthy());
  expect(readPayment).toHaveBeenLastCalledWith({ ...request, live: true });
  view.unmount();

  const reopened = open(AFFAIRE_A, "preview");
  await waitFor(() => expect(reopened.result.current.data).toBeTruthy());
  expect(readPayment.mock.calls).toEqual([[request], [{ ...request, live: true }], [request]]);
});

it("does not enqueue a payment read for a dialog discarded in the same turn", async () => {
  open().unmount();
  await act(async () => { await Promise.resolve(); });
  expect(readPayment).not.toHaveBeenCalled();
});

it("discards even a cancelled choice between dialogs and ignores former stored preferences", async () => {
  const first = await choose();
  expect(localStorage).toHaveLength(0);
  first.rerender({ project: AFFAIRE_A, dialog: null });
  first.rerender({ project: AFFAIRE_A, dialog: "take-on" });
  await waitFor(() => expect(first.result.current.ready).toBe(true));
  expect(first.result.current.shown.source).toBe("chatgpt_plan");
  first.unmount();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(SELECTED));
  readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan", 3100, NEXT_KEY));
  const reopened = open(AFFAIRE_B, "remeasure");
  expect(reopened.result.current.ready).toBe(false);
  await waitFor(() => expect(reopened.result.current.ready).toBe(true));
  expect(reopened.result.current.shown.source).toBe("chatgpt_plan");
  expect(reopened.result.current.choice).toBeUndefined();
});

it("starts the page from Mon profil, ignores stored billing choices and keeps model changes on this page only", async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(SELECTED));
  const view = renderHook(() => useTakeoffPaymentSettings(AFFAIRE_A, "preparation", false, "profile"), { wrapper: PaymentSession });
  expect(view.result.current.ready).toBe(false);
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  expect(view.result.current.shown.source).toBe("chatgpt_plan");
  act(() => view.result.current.setValue(SELECTED));
  expect(view.result.current.choice).toBeUndefined();
  act(() => view.result.current.setValue({ source: "chatgpt_plan", preferences: { model: "modele-forfait", reasoningEffort: "high" } }));
  expect(view.result.current.choice).toMatchObject({ effort: "high" });
  expect(view.result.current.choice).not.toHaveProperty("source");
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(SELECTED);
  readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
  act(() => view.result.current.reload());
  await waitFor(() => expect(view.result.current.choice).toMatchObject({ model: "gpt-6.1-sol", effort: "medium", expectedMaxCostCents: 2500 }));
  expect(view.result.current.choice).not.toHaveProperty("source");
  expect(view.result.current.choice).toBe(view.result.current.explicitChoice);
});

it("does not switch to a working key when the profile plan is disconnected", async () => {
  const options = fixtureTakeoffPaymentOptions("chatgpt_plan");
  if (!options.ok) throw new Error("Missing test fixture");
  options.data.chatGptConnectionId = null;
  options.data.planSetting = null;
  readPayment.mockResolvedValue(options);
  const view = renderHook(() => useTakeoffPaymentSettings(AFFAIRE_A, "preparation", false, "profile"), { wrapper: PaymentSession });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.choice).toBeUndefined();
  expect(view.result.current.shown.source).toBeNull();
});

it("lets only the brief wait for a disconnected plan, without choosing the available key", async () => {
  const options = fixtureTakeoffPaymentOptions("chatgpt_plan");
  if (!options.ok) throw new Error("Missing test fixture");
  options.data.chatGptConnectionId = null;
  options.data.planSetting = null;
  readPayment.mockResolvedValue(options);
  const view = open(AFFAIRE_A, "brief");
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  expect(view.result.current.choice).toBeUndefined();
  expect(view.result.current.shown.source).toBeNull();
  view.rerender({ project: AFFAIRE_A, dialog: "take-on" });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.ready).toBe(false);
});

it("does not share memorised settings across accounts or tenants, or send a former selection for a non-payer", async () => {
  (await choose()).unmount();
  for (const [member, tenant] of [[OTHER_MEMBER, TENANT], [MEMBER, OTHER_TENANT]]) {
    const view = open(AFFAIRE_A, "relaunch", member, tenant);
    await waitFor(() => expect(view.result.current.data).toBeTruthy());
    expect(view.result.current.shown.source).toBe("chatgpt_plan");
    expect(view.result.current.choice).toBeUndefined();
    view.unmount();
  }

  readPayment.mockResolvedValueOnce(NO_PAYMENT_OPTIONS).mockResolvedValueOnce(NO_PAYMENT_OPTIONS);
  const nonPayer = open(AFFAIRE_A, "technical-review");
  await waitFor(() => expect(nonPayer.result.current.loading).toBe(false));
  expect(nonPayer.result.current.ready).toBe(true);
  expect(nonPayer.result.current.hasExplicitSelection).toBe(false);
  expect(nonPayer.result.current.error).toBeNull();
  expect(nonPayer.result.current.shown.source).toBeNull();
  expect(nonPayer.result.current.choice).toBeUndefined();
  nonPayer.unmount();

  const explicitNonPayer = open(AFFAIRE_A, "paid-review", MEMBER, TENANT, true);
  await waitFor(() => expect(explicitNonPayer.result.current.loading).toBe(false));
  expect(explicitNonPayer.result.current.ready).toBe(false);
  expect(explicitNonPayer.result.current.explicitChoice).toBeUndefined();
  explicitNonPayer.unmount();

  const payer = open(AFFAIRE_B, "take-on");
  await waitFor(() => expect(payer.result.current.shown.source).toBe("chatgpt_plan"));
});

it.each(["source", "model", "effort"] as const)("blocks paid fallback when the selected %s is no longer available and requires a valid explicit choice", async (missing) => {
  (await choose()).unmount();
  const response = fixtureTakeoffPaymentOptions("chatgpt_plan");
  if (!response.ok) throw new Error("Missing test fixture");
  const { options } = response.data;
  const key = options.personal_api_key;
  if (!key?.ok) throw new Error("Missing key fixture");
  if (missing === "source") options.personal_api_key = { ok: false, reason: "source_unavailable", message: "Fictional key removed." };
  if (missing === "model") key.models = key.models.filter(({ id }) => id !== SELECTED.preferences.model);
  if (missing === "effort") key.models = key.models.map((model) => model.id === SELECTED.preferences.model
    ? { ...model, reasoningEfforts: ["medium"] } : model);
  readPayment.mockResolvedValue(response);

  const view = open(AFFAIRE_B, "remeasure");
  await waitFor(() => expect(view.result.current.data).toBeTruthy());
  act(() => view.result.current.setValue(SELECTED));
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.choice).toBeUndefined();
  expect(view.result.current.explicitChoice).toBeUndefined();

  act(() => view.result.current.setValue({
    source: "chatgpt_plan", preferences: { model: "modele-forfait", reasoningEffort: "high" },
  }));
  expect(view.result.current.ready).toBe(true);
  expect(view.result.current.choice).toMatchObject({ source: "chatgpt_plan", model: "modele-forfait", effort: "high" });
});

it("blocks on unavailable options and restores the profile on reload", async () => {
  (await choose()).unmount();
  readPayment.mockRejectedValueOnce(new Error("Fictional options read failure"));
  const view = open(AFFAIRE_B, "relaunch");
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.choice).toBeUndefined();
  expect(view.result.current.notice).toBeNull();
  expect(view.result.current.error).toBeTruthy();

  readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan", 3100, NEXT_KEY));
  act(() => view.result.current.reload({ live: true }));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  expect(view.result.current.choice).toBeUndefined();
  expect(readPayment).toHaveBeenLastCalledWith({ projectId: AFFAIRE_B, live: true, viewer: { tenantId: TENANT, userId: MEMBER } });
});

it("keeps an outdated viewer blocked through an options reload even without a remembered choice", async () => {
  const message = "Le compte ou l’entreprise active a changé. Actualisez la page du métré.";
  readPayment.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "TAKEOFF_PAYMENT_SETTINGS_CHANGED", message } });
  const view = open(AFFAIRE_B, "relaunch", OTHER_MEMBER, OTHER_TENANT);
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.error).toBe(message);
  expect(view.result.current.notice).toBeNull();

  readPayment.mockRejectedValueOnce(new Error("Fictional options read failure"));
  act(() => view.result.current.reload({ live: true }));
  expect(view.result.current.ready).toBe(false);
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.error).toBe(message);

  view.unmount();
  readPayment.mockRejectedValueOnce(new Error("Fictional options read failure after reopening"));
  const reopened = open(AFFAIRE_B, "another-relaunch", OTHER_MEMBER, OTHER_TENANT);
  expect(reopened.result.current.ready).toBe(false);
  await waitFor(() => expect(reopened.result.current.loading).toBe(false));
  expect(reopened.result.current.ready).toBe(false);
  expect(reopened.result.current.error).toBe(message);

  const differentViewer = open(AFFAIRE_B, "another-relaunch");
  await waitFor(() => expect(differentViewer.result.current.ready).toBe(true));
  expect(differentViewer.result.current.error).toBeNull();
});

it("blocks the actual confirmation until the member explicitly chooses automatic effort on a model with no levels left", async () => {
  (await choose()).unmount();
  const response = fixtureTakeoffPaymentOptions("chatgpt_plan");
  if (!response.ok) throw new Error("Missing test fixture");
  const key = response.data.options.personal_api_key;
  if (!key?.ok) throw new Error("Missing key fixture");
  key.preferences = SELECTED.preferences;
  key.models = key.models.map((model) => model.id === SELECTED.preferences.model
    ? { ...model, reasoningEfforts: [], defaultReasoningEffort: null } : model);
  readPayment.mockResolvedValue(response);

  const user = userEvent.setup();
  render(<PaymentSession>
    <TakeoffAssumeControls projectId={AFFAIRE_B} requestId="resume-request" revision={4} action="resume"
      label="Reprendre sur mon forfait" busyLabel="Reprise…" onChanged={vi.fn()} />
  </PaymentSession>);
  await user.selectOptions(await screen.findByLabelText("Source IA"), "personal_api_key");
  expect(await screen.findByRole("alert")).toHaveTextContent(/niveau de raisonnement sélectionné n’est plus proposé/);
  const effort = screen.getByRole("combobox", { name: "Effort de raisonnement" });
  const submit = screen.getByRole("button", { name: "Reprendre avec ma clé API" });
  expect(effort).toHaveValue("high");
  expect(submit).toBeDisabled();
  await user.click(submit);
  expect(assume).not.toHaveBeenCalled();

  await user.selectOptions(effort, "auto");
  expect(submit).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(submit);
  await waitFor(() => expect(assume).toHaveBeenCalledExactlyOnceWith({
    projectId: AFFAIRE_B, requestId: "resume-request", seenRevision: 4, action: "resume",
    paymentChoice: { ...CURRENT_OPTIONS, effort: null },
  }));
});
