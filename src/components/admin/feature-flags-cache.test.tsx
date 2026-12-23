import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FeatureFlagsAdminClient } from "@/app/dashboard/admin/flags/FeatureFlagsAdminClient";
import { SuggestionLearningAdminClient } from "@/app/dashboard/admin/suggestion-learning/SuggestionLearningAdminClient";
import { APP_SWR_CONFIG } from "@/app/providers";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";

// The two flag settings screens and useFeatureFlag in one tab, with the real SWR over a fake network. Fictional ids.
const TENANT = "00000000-0000-4000-8000-000000000001";
const LEARNING = "EST_163_SUGGESTION_LEARNING";
const THRESHOLD = "EST_163_SUGGESTION_LEARNING_THRESHOLD";
const ACTIVE_READ = `GET /api/feature-flags?tenant_id=${TENANT}`;
const FULL_READ = `${ACTIVE_READ}&include_inactive=true`;

type Flag = { tenant_id: string; flag_key: string; enabled: boolean; value: string | null };
const server: { flags: Flag[]; fullRead: "ok" | "failing" | "malformed" } = { flags: [], fullRead: "ok" };
const sent: string[] = [];

const flag = (flag_key: string, enabled: boolean, value: string | null = null): Flag =>
  ({ tenant_id: TENANT, flag_key, enabled, value });
const answer = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));

function Reader({ name }: { name: string }) {
  const { enabled, value, isLoading } = useFeatureFlag(name);
  return <p>{isLoading ? "lecture" : `${name} ${enabled ? "actif" : "inactif"} ${value ?? "sans valeur"}`}</p>;
}

/** One tab: `show` navigates, the cache stays. */
function openTab() {
  const profile = { id: "00000000-0000-4000-8000-000000000002", full_name: "Membre fictif", phone: null, job_title: null,
    work_email: null, role: "admin", ui_mode: "expert", tenant_id: TENANT, tenant_role: "admin" } as unknown as UserProfile;
  const cache = new Map();
  const page = (children: ReactNode) => (
    <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => cache }}>
      <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}>{children}</UserProvider>
    </SWRConfig>
  );
  const view = render(page(null));
  return { show: (children: ReactNode) => view.rerender(page(children)) };
}

beforeEach(() => {
  server.flags = [flag(LEARNING, false), flag("STALE_PRICE_DAYS", false, "90"), flag(THRESHOLD, false, "7")];
  server.fullRead = "ok";
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("/api/admin/suggestion-learning")) {
      return answer({ config: { enabled: false, threshold: 3, retention_months: 12 }, proposals: [], by_rule_id: {} });
    }
    if (init?.method === "PATCH") {
      const patch = JSON.parse(init.body as string) as Partial<Flag> & { flag_key: string };
      const before = server.flags.find((entry) => entry.flag_key === patch.flag_key) ?? flag(patch.flag_key, false);
      const updated = { ...before, ...patch };
      server.flags = [...server.flags.filter((entry) => entry !== before), updated];
      return answer({ tenant_id: TENANT, flag: updated });
    }
    if (!url.includes("include_inactive=true")) {
      return answer({ tenant_id: TENANT, flags: server.flags.filter((entry) => entry.enabled) });
    }
    if (server.fullRead === "failing") {
      return new Response(JSON.stringify({ ok: false, error: { message: "Indisponible." } }), { status: 503 });
    }
    return answer({ tenant_id: TENANT, flags: server.fullRead === "malformed" ? null : server.flags });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("feature flags cache of a tab", () => {
  it("never gives useFeatureFlag the inactive flags the learning screen has read", async () => {
    const tab = openTab();
    tab.show(<SuggestionLearningAdminClient tenantId={TENANT} />);
    await screen.findByDisplayValue("7");

    tab.show(<Reader name="STALE_PRICE_DAYS" />);
    expect(await screen.findByText("STALE_PRICE_DAYS inactif sans valeur")).toBeInTheDocument();
    expect(sent).toContain(ACTIVE_READ);
  });

  it("gives the learning screen the inactive flags when the active ones were read just before", async () => {
    const tab = openTab();
    tab.show(<Reader name="STALE_PRICE_DAYS" />);
    await screen.findByText("STALE_PRICE_DAYS inactif sans valeur");

    tab.show(<SuggestionLearningAdminClient tenantId={TENANT} />);
    expect(await screen.findByDisplayValue("7")).toBeInTheDocument();
    expect(sent).toContain(FULL_READ);
  });

  it.each([
    ["Activer l'apprentissage", LEARNING, `${LEARNING} actif sans valeur`],
    ["Enregistrer le seuil et la rétention", THRESHOLD, `${THRESHOLD} actif 7`],
  ])("reads the active flags again after « %s » on the learning screen", async (button, name, expected) => {
    openTab().show(<><Reader name={name} /><SuggestionLearningAdminClient tenantId={TENANT} /></>);
    await screen.findByDisplayValue("7");
    await screen.findByText(`${name} inactif sans valeur`);
    sent.length = 0;

    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(sent.filter((request) => request === ACTIVE_READ)).toHaveLength(1);
  });

  it("shares one full read between the two settings screens, every change included", async () => {
    const tab = openTab();
    tab.show(<SuggestionLearningAdminClient tenantId={TENANT} />);
    await screen.findByDisplayValue("7");
    fireEvent.click(screen.getByRole("button", { name: "Activer l'apprentissage" }));
    await screen.findByText("Apprentissage activé.");
    fireEvent.change(screen.getByDisplayValue("7"), { target: { value: "9" } });
    fireEvent.change(screen.getByDisplayValue("12"), { target: { value: "24" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le seuil et la rétention" }));
    await screen.findByText("Configuration de l'apprentissage mise à jour.");

    tab.show(<FeatureFlagsAdminClient tenantId={TENANT} />);
    expect(screen.getAllByRole("button", { name: `Désactiver ${LEARNING}` }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Activer STALE_PRICE_DAYS" }).length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue("9").length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue("24").length).toBeGreaterThan(0);
    expect(sent.filter((request) => request === FULL_READ)).toHaveLength(1);
  });

  it("never leaves the flags screen with only the flag saved while the full read was failing", async () => {
    server.fullRead = "failing";
    const tab = openTab();
    tab.show(<SuggestionLearningAdminClient tenantId={TENANT} />);
    await screen.findByText("Indisponible.");
    server.fullRead = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Activer l'apprentissage" }));
    await screen.findByText("Apprentissage activé.");

    tab.show(<FeatureFlagsAdminClient tenantId={TENANT} />);
    expect(screen.getAllByRole("button", { name: `Désactiver ${LEARNING}` }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Activer STALE_PRICE_DAYS" }).length).toBeGreaterThan(0);
  });

  it("refuses a full read without a list on both settings screens", async () => {
    server.fullRead = "malformed";
    const tab = openTab();
    tab.show(<FeatureFlagsAdminClient tenantId={TENANT} />);
    expect(await screen.findByText("Réponse des fonctionnalités invalide.")).toBeInTheDocument();

    tab.show(<SuggestionLearningAdminClient tenantId={TENANT} />);
    await waitFor(() => expect(screen.getByText("Réponse des fonctionnalités invalide.")).toBeInTheDocument());
  });
});
