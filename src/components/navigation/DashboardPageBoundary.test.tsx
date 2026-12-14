import { act, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, use, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { DashboardPageBoundary, useEstimateOpening } from "./DashboardPageBoundary";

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

async function begin({ source, href = estimate, target = href, history = false, click = true }: {
  source: string;
  href?: string;
  target?: string;
  history?: boolean;
  click?: boolean;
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
          <Screen href={href} pending={started ? promise : null} />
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

it.each(["tab=versions", "view=overview&tab=versions", "view=estimate"])("keeps the hub visible when its %s link opens a version", async (view) => {
  const finish = await begin({ source: `${hub}?${view}` });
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
  { source: `${hub}?view=overview`, href: `${estimate}/edit` },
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
