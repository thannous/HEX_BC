import { act, fireEvent, render, screen } from "@testing-library/react";
import { use, useState, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { DashboardPageBoundary } from "./DashboardPageBoundary";
import { NavigationFeedbackProvider, NavigationLink, useEditorNavigationPending } from "./NavigationFeedback";

const estimate = "/dashboard/estimates/636807e5-2fa2-4efb-925a-da579a10ab72";
const address = window.location.href;
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => router,
}));
vi.mock("next/link", () => ({
  default: ({ children, onNavigate }: { children: ReactNode; onNavigate: (event: { preventDefault(): void }) => void }) =>
    <button onClick={onNavigate}>{children}</button>,
}));

afterEach(() => {
  window.history.replaceState(null, "", address);
  vi.resetAllMocks();
});

function Content({ pending }: { pending: Promise<string> | null }) {
  return <h1>{pending ? use(pending) : "Devis"}</h1>;
}

it.each([false, true])("tracks only the editor transition and releases the page on completion (replace %s)", async replace => {
  const { promise, resolve } = Promise.withResolvers<string>();
  window.history.replaceState(null, "", estimate);
  function Page() {
    const [opening, setOpening] = useState(false);
    const enteringEditor = useEditorNavigationPending();
    const begin = () => setOpening(true);
    router[replace ? "replace" : "push"].mockImplementation(begin);
    return (
      <main inert={enteringEditor}>
        <DashboardPageBoundary dashboard="Accueil" estimate="Veuillez patienter">
          <NavigationLink href={estimate + "/edit"} onNavigate={event => event.preventDefault()}>Annuler</NavigationLink>
          <NavigationLink href={estimate + "/edit"} replace={replace} scroll={false}>Éditer</NavigationLink>
          <Content pending={opening ? promise : null} />
        </DashboardPageBoundary>
      </main>
    );
  }
  render(<NavigationFeedbackProvider><Page /></NavigationFeedbackProvider>);
  fireEvent.click(screen.getByText("Annuler"));
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  await act(async () => { fireEvent.click(screen.getByText("Éditer")); });
  expect(router[replace ? "replace" : "push"]).toHaveBeenCalledExactlyOnceWith(estimate + "/edit", { scroll: false });
  expect(screen.getByText("Devis")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Chargement en cours");
  expect(screen.getByRole("main")).toHaveAttribute("inert");
  await act(async () => resolve("Prêt"));
  expect(screen.getByText("Prêt")).toBeVisible();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("main")).not.toHaveAttribute("inert");
});
