import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const { listed } = vi.hoisted(() => ({ listed: { notifications: [] as unknown[], awaitingReview: 0 } }));

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: (props: React.ComponentProps<"a">) => <a data-client-navigation="true" {...props} />,
}));
vi.mock("./actions", () => ({ markTakeoffCompletionRead: vi.fn() }));
vi.mock("@/lib/takeoff/completion-notifications", () => ({
  listTakeoffCompletionNotifications: async () => ({ hasOlder: false, takeoffEnabled: true, notifications: listed.notifications }),
}));

vi.mock("@/lib/estimates/assembly-review-server", () => ({
  countAssembliesAwaitingReview: async () => listed.awaitingReview,
}));

import NotificationsPage from "./page";

const notice = {
  finished_at: "2026-11-20T08:00:00.000Z", read_at: "2026-11-20T08:01:00.000Z", delivery_state: "sent",
};
const success = {
  ...notice, id: "a1000000-0000-4000-8000-000000000001", outcome: "success", reason_code: null,
  project_id: "a1000000-0000-4000-8000-000000000002", job_id: "a1000000-0000-4000-8000-000000000003",
  project: { name: "Affaire fictive" }, job: { estimate_version_id: null, error_code: null },
};
const failure = {
  ...notice, id: "a1000000-0000-4000-8000-000000000004", outcome: "failure", reason_code: "AI_PROVIDER",
  project_id: "a1000000-0000-4000-8000-000000000005", job_id: "a1000000-0000-4000-8000-000000000006",
  project: { name: "Seconde affaire" }, job: { estimate_version_id: null, error_code: "AI_PROVIDER" },
};

afterEach(() => { vi.unstubAllEnvs(); });

async function render(...notifications: unknown[]) {
  listed.notifications = notifications;
  return renderToStaticMarkup(await NotificationsPage({ searchParams: Promise.resolve({}) }));
}

// While the notices do not leave by e-mail, nobody waits for one: the notification itself is complete without it.
it.each([["unavailable", "Livraison indisponible"], ["unknown", "Livraison à vérifier"], ["failed", "E-mail non envoyé"]])(
  "speaks of an e-mail that did not arrive (%s) only when the notices leave by e-mail", async (delivery_state, label) => {
    vi.stubEnv("MERGEONE_NOTICE_EMAILS", "");
    const off = await render({ ...success, delivery_state });
    expect(off).not.toContain(label);
    expect(off).toContain("Affaire fictive");
    expect(off).toContain("Ouvrir la revue");
    expect(off).toBe(await render(success));

    vi.stubEnv("MERGEONE_NOTICE_EMAILS", "1");
    expect(await render({ ...success, delivery_state })).toContain(label);
  });

it("links a completed versionless job directly to its review", async () => {
  const markup = await render(success);
  expect(markup).toContain('href="/dashboard/affaires/a1000000-0000-4000-8000-000000000002/takeoff/a1000000-0000-4000-8000-000000000003/review"');
  expect(markup).toContain("Ouvrir la revue");
});

it("opens a failure on its own job, with a fresh activity page and the same French reason", async () => {
  const markup = await render(failure);
  expect(markup).toMatch(
    /<a href="\/dashboard\/affaires\/a1000000-0000-4000-8000-000000000005\/takeoff\?job=a1000000-0000-4000-8000-000000000006"[^>]*aria-label="Ouvrir le suivi du métré"[^>]*>Ouvrir<\/a>/,
  );
  expect(markup).toContain("Le service d&#x27;analyse n&#x27;a pas pu terminer le métré.");
});

// A requester who launched as an administrator and is now a director still reads the affaire, so the notice is
// theirs; the job's own rule hides the job. The reason and the link come from the notice itself.
it("gives a requester who can no longer read the job its reason and a link they may open", async () => {
  const markup = await render({ ...failure, job: null }, { ...success, job: null });
  expect(markup).toContain("Le service d&#x27;analyse n&#x27;a pas pu terminer le métré.");
  expect(markup).not.toContain("Le traitement n&#x27;a pas pu terminer le métré. Consultez l&#x27;activité de l&#x27;affaire.");
  expect(markup).toMatch(
    /<a href="\/dashboard\/affaires\/a1000000-0000-4000-8000-000000000005\/takeoff\?job=a1000000-0000-4000-8000-000000000006"[^>]*aria-label="Ouvrir le suivi du métré"[^>]*>Ouvrir<\/a>/,
  );
  // No review link the director could not open: the success leads to its shared end on the affaire.
  expect(markup).not.toContain("/review");
  expect(markup).toMatch(
    /<a href="\/dashboard\/affaires\/a1000000-0000-4000-8000-000000000002\/takeoff\?job=a1000000-0000-4000-8000-000000000003"[^>]*aria-label="Ouvrir le suivi du métré"[^>]*>Ouvrir<\/a>/,
  );
});

it("says which of the two happened when nobody took the analysis or it waited past the ceiling", async () => {
  const markup = await render(
    { ...failure, reason_code: "TAKEOFF_WORKER_NOT_STARTED", job: null },
    { ...failure, id: "a1000000-0000-4000-8000-000000000007", reason_code: "TAKEOFF_WORKER_QUEUE_EXPIRED", job: null },
  );
  expect(markup).toContain("L&#x27;analyse n&#x27;a pas pu démarrer sur le poste autorisé.");
  expect(markup).toContain("L&#x27;analyse attendait encore son tour sur le poste autorisé quand le délai d&#x27;attente maximal a expiré : elle n&#x27;a pas démarré.");
});

// The end of a launch request has no job of its own (one request may read several plans): its link opens the takeoff's
// zone on the affaire, which offers each of its reviews.
it("opens the end of a launch request on the takeoff's zone of its affaire", async () => {
  const markup = await render({ ...success, id: "a1000000-0000-4000-8000-000000000008", subject_kind: "request",
    request_id: "a1000000-0000-4000-8000-000000000009", job_id: null, job: null });
  expect(markup).toMatch(/<a [^>]*href="\/dashboard\/affaires\/a1000000-0000-4000-8000-000000000002\?view=takeoff#metre"[^>]*aria-label="Ouvrir l&#x27;état du métré"[^>]*>Ouvrir<\/a>/);
});

// Lot 4, the entries: the end of a request read against the affaire's list is reviewed in the table of items, the
// request's plans above it; a request of the first format keeps its zone (above).
it("opens the end of a request read against the list on the table of items, the request named", async () => {
  const markup = await render({ ...success, id: "a1000000-0000-4000-8000-000000000010", subject_kind: "request",
    request_id: "a1000000-0000-4000-8000-000000000011", job_id: null, job: null, readsList: true });
  expect(markup).toMatch(/<a [^>]*href="\/dashboard\/affaires\/a1000000-0000-4000-8000-000000000002\/takeoff\?request=a1000000-0000-4000-8000-000000000011#postes-du-metre"[^>]*aria-label="Ouvrir les postes du métré"[^>]*>Ouvrir<\/a>/);
  expect(markup).not.toContain("view=overview");
});

// What waits for a validation is shown as long as it waits, above the dated notices; the count is 0 for a member
// who cannot validate (countAssembliesAwaitingReview).
it("tells a validator how many ouvrages wait and opens the library on them", async () => {
  listed.awaitingReview = 7;
  try {
    const markup = await render(success);
    expect(markup).toContain("7 ouvrages attendent une validation");
    expect(markup).toContain("Tant qu&#x27;ils ne sont pas validés, ils ne peuvent pas entrer dans un devis.");
    expect(markup).toMatch(
      /<a (?=[^>]*aria-label="Ouvrir les ouvrages à valider")[^>]*href="\/dashboard\/estimates\/assemblies\?statut=a-valider"[^>]*>Ouvrir<\/a>/,
    );
    listed.awaitingReview = 1;
    const single = await render();
    expect(single).toContain("1 ouvrage attend une validation");
    expect(single).toContain("Ouvrir l&#x27;ouvrage à valider");
  } finally {
    listed.awaitingReview = 0;
  }
});

it("shows no ouvrage notice when nothing waits", async () => {
  expect(await render(success)).not.toContain("une validation");
});
