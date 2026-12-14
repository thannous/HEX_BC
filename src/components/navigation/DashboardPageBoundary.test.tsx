import { act, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, Suspense, use, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { DashboardPageBoundary, InitialEstimateBoundary, useEstimateOpening } from "./DashboardPageBoundary";

const address = vi.hoisted(() => ({ value: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => address.value }));

const hub = "/dashboard/affaires/39f342a0-898f-4613-9577-50b9eb6e2fc3";
const estimate = "/dashboard/estimates/636807e5-2fa2-4efb-925a-da579a10ab72";
const other = "/dashboard/estimates/1ab673be-e50a-4925-9366-026950a47d73";
const initial = window.location.href;

afterEach(() => {
  window.history.replaceState(null, "", initial);
});

function Screen({ pending, href }: { pending: Promise<string> | null; href: string }) {
  const opening = useEstimateOpening();
  if (pending) return <p>{use(pending)}</p>;
  return <button onClick={() => opening?.(new URL(href, window.location.href))}>Consulter</button>;
}

async function begin({ source, href = estimate, target = href, history = false, click = true, large = false }: {
  source: string;
  href?: string;
  target?: string;
  history?: boolean;
  click?: boolean;
  large?: boolean;
}) {
  window.history.replaceState(null, "", source);
  address.value = window.location.pathname;
  const { promise, resolve } = Promise.withResolvers<string>();
  function Router() {
    const [started, setStarted] = useState(false);
    return (
      <>
        <button onClick={() => startTransition(() => setStarted(true))}>Changer de page</button>
        <DashboardPageBoundary dashboard="Accueil" estimate="Chargement">
          {started && large ? (
            <InitialEstimateBoundary stream><Screen href={href} pending={promise} /></InitialEstimateBoundary>
          ) : (
            <Screen href={href} pending={started ? promise : null} />
          )}
        </DashboardPageBoundary>
      </>
    );
  }
  render(<Router />);
  if (click) fireEvent.click(screen.getByText("Consulter"));
  if (history) fireEvent.popState(window);
  address.value = new URL(target, window.location.href).pathname;
  await act(async () => { fireEvent.click(screen.getByText("Changer de page")); });
  return async () => {
    await act(async () => resolve("Version prête"));
    expect(screen.getByText("Version prête")).toBeVisible();
  };
}

it.each([
  [estimate, false, "Réponse initiale"],
  [estimate, true, "Chargement"],
  [`${estimate}/edit`, false, "Réponse initiale"],
  [`${estimate}/edit`, true, "Chargement"],
  [`${estimate}/print`, false, "Chargement"],
  ["/dashboard/estimates/new", false, "Chargement"],
  [hub, false, "Accueil"],
] as const)("chooses the first response boundary for %s (large %s)", async (path, large, placeholder) => {
  address.value = path;
  const { promise, resolve } = Promise.withResolvers<string>();
  const pending = <Screen href={estimate} pending={promise} />;
  await act(async () => {
    render(
      <Suspense fallback="Réponse initiale">
        <DashboardPageBoundary dashboard="Accueil" estimate="Chargement">
          <InitialEstimateBoundary stream={large}>{pending}</InitialEstimateBoundary>
        </DashboardPageBoundary>
      </Suspense>
    );
  });
  expect(screen.getByText(placeholder)).toBeVisible();
  await act(async () => resolve("Prêt"));
  expect(screen.getByText("Prêt")).toBeVisible();
  expect(screen.queryByText(placeholder)).toBeNull();
});

it.each([false, true])("preserves draft input across a refresh that changes streaming (initially %s)", (stream) => {
  address.value = estimate;
  const tree = (pending: boolean) => (
    <DashboardPageBoundary dashboard="Accueil" estimate="Chargement">
      <InitialEstimateBoundary stream={pending}>
        <input aria-label="Objet" />
      </InitialEstimateBoundary>
    </DashboardPageBoundary>
  );
  const { rerender } = render(tree(stream));
  const field = screen.getByLabelText("Objet");
  fireEvent.change(field, { target: { value: "Offre révisée" } });
  rerender(tree(!stream));
  expect(screen.getByLabelText("Objet")).toBe(field);
  expect(field).toHaveValue("Offre révisée");
});

it("keeps the hub visible even when the estimate would stream on a direct visit", async () => {
  const finish = await begin({ source: hub, large: true });
  expect(screen.getByText("Consulter")).toBeVisible();
  expect(screen.queryByText("Chargement")).toBeNull();
  await finish();
});

it.each(["tab=versions", "view=overview&tab=versions", "view=estimate"])("keeps the hub visible when its %s link opens a version", async (view) => {
  const finish = await begin({ source: `${hub}?${view}` });
  expect(screen.getByText("Consulter")).toBeVisible();
  expect(screen.queryByText("Chargement")).toBeNull();
  await finish();
});

it("keeps the previous detail visible when a slow editor would stream on a direct visit", async () => {
  const finish = await begin({ source: estimate, href: `${estimate}/edit`, large: true });
  expect(screen.getByText("Consulter")).toBeVisible();
  expect(screen.queryByText("Chargement")).toBeNull();
  await finish();
});

it.each([
  estimate,
  hub,
  `${hub}?view=overview`,
  `${hub}?view=estimate`,
])("waits for the editor on a tracked link from %s", async (source) => {
  const finish = await begin({ source, href: `${estimate}/edit` });
  expect(screen.getByText("Consulter")).toBeVisible();
  expect(screen.queryByText("Chargement")).toBeNull();
  await finish();
});

it.each([
  { source: `${estimate}/edit` },
  { source: `${hub}?view=documents` },
  { source: `${hub}?tab=versions#intake` },
  { source: `${hub}?intakeFilter=all` },
  { source: `${hub}?view=estimate&metreOptions=1` },
  { source: `${hub}?view=overview&intakeDocument=id` },
  { source: `${hub}/takeoff?view=overview` },
  { source: `${hub}?view=overview`, href: `${estimate}/edit?openVersionZero=1` },
  { source: `${hub}?view=documents`, href: `${estimate}/edit` },
  { source: `${hub}?view=estimate&metreOptions=1`, href: `${estimate}/edit` },
  { source: `${hub}/takeoff`, href: `${estimate}/edit` },
  { source: hub, href: `${estimate}/edit`, target: `${other}/edit` },
  { source: estimate, href: `${other}/edit` },
  { source: estimate, href: `${estimate}/edit`, click: false },
  { source: estimate, href: `${estimate}/edit`, history: true },
  { source: estimate, href: `${estimate}/edit#ligne` },
  { source: `${estimate}?historyPage=2`, href: `${estimate}/edit` },
  { source: `${estimate}/edit`, href: `${other}/edit` },
  { source: hub, href: `https://outside.invalid${estimate}/edit`, target: `${estimate}/edit` },
  { source: `${hub}?view=overview`, href: `${estimate}?historyPage=2` },
  { source: `${hub}?view=overview`, target: other },
  { source: `${hub}?view=overview`, history: true },
  { source: `${hub}?view=overview`, click: false },
  { source: estimate, target: other },
])("shows a fresh placeholder without keeping another screen interactive for %o", async (options) => {
  const finish = await begin(options);
  expect(screen.getByText("Chargement")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Consulter" })).toBeNull();
  await finish();
});
