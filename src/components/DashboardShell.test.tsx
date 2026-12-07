import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import postcss, { type AtRule } from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/dashboard", widthRem: 90 }));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
// A plain anchor: following a link is not this file's subject.
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: unknown }) => {
    const { onNavigate: _followed, ...anchor } = props;
    void _followed;
    return <a data-prefetch={String(prefetch)} {...anchor} onClick={(event) => { event.preventDefault(); anchor.onClick?.(event); }} />;
  },
}));
const member = vi.hoisted(() => ({
  profile: { id: "00000000-0000-4000-8000-000000000001", tenant_role: "admin" },
  tenantId: null,
}));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => member, useOptionalUserContext: () => member }));
vi.mock("@/hooks/useUiMode", () => ({ useUiMode: () => ({ isExpert: true, setMode: vi.fn() }) }));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false }) }));
vi.mock("@/hooks/useTakeoffEnabled", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/useTakeoffEnabled")>(),
  useTakeoffEnabled: () => ({ status: "ready", enabled: true }),
}));
// The address' reader without its lazy loading: the sidebar is there from the first render, as after it loads.
vi.mock("@/components/shell/page-navigation-from-address", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/shell/page-navigation-from-address")>(),
  AddressNavigation: (await import("@/components/shell/address-navigation")).AddressNavigation,
}));

import { affairePageNavigation } from "@/components/affaires/affaire-page-navigation";
import { AffaireSectionRow } from "@/components/affaires/AffaireSectionRow";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";

import { DashboardShell } from "./DashboardShell";
import styles from "./DashboardShell.module.css";

const PROJECT = "0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
const SHELL_CSS = readFileSync(join(process.cwd(), "src/components/DashboardShell.module.css"), "utf8");

/** Whether a media query of the shell's stylesheet holds at a width, for a mouse on a screen that allows motion. */
function mediaHolds(params: string, widthRem: number) {
  const px = (value: string, unit: string) => unit === "px" ? Number(value) / 16 : Number(value);
  return params.split(/\s+and\s+/).every((feature) => {
    const range = /^\(([\d.]+)(rem|px) <= width <= ([\d.]+)(rem|px)\)$/.exec(feature);
    if (range) return px(range[1], range[2]) <= widthRem && widthRem <= px(range[3], range[4]);
    const bound = /^\(width (>=|<) ([\d.]+)(rem|px)\)$/.exec(feature);
    if (!bound) return false;
    return bound[1] === ">=" ? widthRem >= px(bound[2], bound[3]) : widthRem < px(bound[2], bound[3]);
  });
}

/**
 * Brings the shell's stylesheet into the test page as it applies at a width, its class names as the module hashes
 * them: jsdom then applies what it shows and hides. Rules jsdom cannot match (:has, :global) stay out.
 */
function applyShellRules(widthRem: number) {
  const rules: string[] = [];
  const add = (selectors: string[], body: string) => {
    const selector = selectors.filter((one) => !/:has\(|:global\(/.test(one)).join(", ");
    if (!selector) return;
    rules.push(`${selector.replace(/\.([a-zA-Z][\w-]*)/g, (whole, name: string) => {
      const hashed = (styles as Record<string, string | undefined>)[name];
      return hashed ? `.${hashed}` : whole;
    })} { ${body} }`);
  };
  postcss.parse(SHELL_CSS).each((node) => {
    if (node.type === "rule") add(node.selectors, node.nodes.map(String).join("; "));
    if (node.type === "atrule" && (node as AtRule).name === "media" && mediaHolds((node as AtRule).params, widthRem)) {
      (node as AtRule).each((inner) => { if (inner.type === "rule") add(inner.selectors, inner.nodes.map(String).join("; ")); });
    }
  });
  const element = document.createElement("style");
  element.textContent = rules.join("\n");
  document.head.append(element);
  return () => element.remove();
}

/** The width, in rem, from which the shell's stylesheet applies a rule whose selector matches. */
function thresholdOf(selector: RegExp) {
  let found: number | null = null;
  postcss.parse(SHELL_CSS).walkAtRules("media", (media) => {
    const from = /^\(width >= ([\d.]+)rem\)$/.exec(media.params);
    if (from && media.some((node) => node.type === "rule" && node.selectors.some((one) => selector.test(one)))) found ??= Number(from[1]);
  });
  if (found === null) throw new Error(`No width rule for ${selector}`);
  return found;
}

function setWidth(widthRem: number) {
  state.widthRem = widthRem;
  window.matchMedia = ((query: string) => ({
    matches: mediaHolds(query.replace(/^\(max-width: (\d+)px\)$/, (_, value: string) => `(width < ${(Number(value) + 1) / 16}rem)`), widthRem),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

// Where the « Menu » leaves for the rail, and where the left columns, unfolded, show a page's sidebar.
const RAIL_FROM = thresholdOf(/^\.narrowOnly$/);
const SIDEBAR_FROM = thresholdOf(/^\.root\[data-columns="unfolded"\] \.sidebar$/);
let removeRules = () => undefined as void;
const originalMatchMedia = window.matchMedia;

function shell(children: React.ReactNode) {
  return (
    <DashboardShell appBuildId={null} appVersion="0.0.0" displayName="Camille Fictive" tenantName="Organisation fictive">
      {children}
    </DashboardShell>
  );
}

function renderShell(pathname: string, widthRem: number, children: React.ReactNode = <h1>Page fictive</h1>) {
  state.pathname = pathname;
  setWidth(widthRem);
  removeRules();
  removeRules = applyShellRules(widthRem);
  const rendered = render(shell(children));
  /** Follows a link inside the application: the shell stays mounted, the address changes. */
  const navigate = (next: string) => {
    state.pathname = next;
    rendered.rerender(shell(children));
  };
  return { ...rendered, navigate };
}

beforeEach(() => { state.pathname = "/dashboard"; });
afterEach(() => {
  vi.useRealTimers();
  removeRules();
  window.matchMedia = originalMatchMedia;
});

describe("the shell without a header", () => {
  it("holds the new affaire, the affaire's way back and sections, the spaces and the account in the bottom bar's Menu", async () => {
    const user = userEvent.setup();
    renderShell(`/dashboard/affaires/${PROJECT}/plans`, RAIL_FROM / 2);
    const bar = screen.getByRole("banner", { name: "MergeOne" });
    // The bar keeps the brand, the search and the Menu; the rest is in the Menu.
    expect(within(bar).getByRole("link", { name: "MergeOne — Accueil" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "Recherche rapide" })).toBeVisible();
    expect(within(bar).queryByRole("navigation", { name: "Navigation globale" })).not.toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /^Compte de / })).not.toBeInTheDocument();

    const opener = within(bar).getByRole("button", { name: "Ouvrir le menu principal" });
    expect(opener).toHaveTextContent("Menu");
    await user.click(opener);
    const menu = await screen.findByRole("dialog", { name: "MergeOne — Menu" });
    expect(within(menu).getByRole("button", { name: "Fermer le menu" })).toHaveFocus();
    expect(within(menu).getByRole("link", { name: "Nouvelle affaire" })).toHaveAttribute("href", "/dashboard/affaires/new");
    const affaire = within(menu).getByRole("group", { name: "Navigation de l'affaire" });
    const links = within(affaire).getAllByRole("link");
    expect(links[0]).toHaveAccessibleName("Toutes les affaires");
    expect(links[0]).toHaveAttribute("href", "/dashboard/affaires");
    expect(links.map((link) => link.textContent)).toContain("Métrés");
    const pages = within(menu).getByRole("navigation", { name: "Menu principal" });
    expect(within(pages).getByRole("link", { name: "Accueil" })).toHaveAttribute("href", "/dashboard");
    const account = within(menu).getByRole("region", { name: "Compte" });
    expect(within(account).getByText("Camille Fictive")).toBeInTheDocument();
    expect(within(account).getByText("Organisation fictive")).toBeInTheDocument();
    expect(within(account).getByRole("link", { name: "Mon profil" })).toHaveAttribute("href", "/dashboard/profile");
    expect(within(account).getByRole("switch", { name: /Mode Expert actif/ })).toBeInTheDocument();
    expect(within(account).getByRole("button", { name: "Se déconnecter" })).toBeInTheDocument();

    await user.click(within(menu).getByRole("button", { name: "Fermer le menu" }));
    expect(screen.queryByRole("dialog", { name: "MergeOne — Menu" })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("puts the account, the spaces and the new affaire in the rail from 64rem, the Menu out of sight", () => {
    renderShell("/dashboard/estimates/list", SIDEBAR_FROM + 4);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    expect(within(rail).getByRole("navigation", { name: "Navigation globale" })).toBeVisible();
    // « Accueil » is the first space: the « M » opens the menu rather than leading home.
    expect(within(within(rail).getByRole("navigation", { name: "Navigation globale" })).getAllByRole("link")[0]).toHaveAccessibleName("Accueil");
    expect(within(rail).queryByRole("link", { name: "MergeOne — Accueil" })).not.toBeInTheDocument();
    expect(within(rail).getByRole("link", { name: "Nouvelle affaire" })).toBeVisible();
    expect(within(rail).getByRole("button", { name: "Compte de Camille Fictive, CF" })).toBeVisible();
    expect(within(rail).getByRole("button", { name: "Se déconnecter" })).toBeVisible();
    expect(within(rail).queryByRole("button", { name: "Ouvrir le menu principal" })).not.toBeInTheDocument();
    // The status bar begins with the product's name, as text.
    const status = screen.getByRole("contentinfo");
    expect(within(status).getByText("MergeOne")).toBeVisible();
    expect(within(status).getByText("MergeOne").closest("a")).toBeNull();
  });

  it("opens the full menu by a press on the « M », its wordmark and labels beside the icons, and closes it on Escape", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    const laidOut = (element: HTMLElement) => getComputedStyle(element).position !== "absolute";
    const spaceLabel = within(within(rail).getByRole("link", { name: "Affaires" })).getByText("Affaires");
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(laidOut(within(opener).getByText("MergeOne"))).toBe(false);
    expect(laidOut(spaceLabel)).toBe(false);

    // A finger or a pencil: a press, no hover.
    act(() => opener.focus());
    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "true");
    expect(laidOut(within(opener).getByText("MergeOne"))).toBe(true);
    expect(laidOut(spaceLabel)).toBe(true);
    // The labels were the controls' names all along: none changed with the menu.
    expect(within(rail).getByRole("link", { name: "Affaires" })).toBe(spaceLabel.closest("a"));

    await user.keyboard("{Escape}");
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(opener).toHaveFocus();
    fireEvent.click(opener);
    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the full menu a mouse opened by resting on the « M » when it is then pressed, and pins it there", () => {
    // The rail's own delays, on a clock the test moves.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const opener = screen.getByRole("button", { name: "Menu MergeOne" });
    const page = screen.getByRole("button", { name: "Action de la page" });
    fireEvent.pointerOver(opener, { pointerType: "mouse" });
    fireEvent.pointerMove(opener, { pointerType: "mouse" });
    expect(opener).toHaveAttribute("aria-expanded", "false");
    // The rest the stylesheet asks before opening has passed.
    act(() => { vi.runOnlyPendingTimers(); });
    expect(opener).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "true");
    // Pinned: the mouse leaving no longer closes it, once the close grace has passed.
    fireEvent.pointerOut(opener, { pointerType: "mouse", relatedTarget: page });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(opener).toHaveAttribute("aria-expanded", "true");
    // A second press closes it.
    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("opens nothing for a mouse the page rendered under until it moves, nor for one that came to press a control", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const opener = screen.getByRole("button", { name: "Menu MergeOne" });
    const account = screen.getByRole("button", { name: "Compte de Camille Fictive, CF" });
    const page = screen.getByRole("button", { name: "Action de la page" });

    // The page rendered under a resting mouse: the browser says it is over the rail, but it did not move there.
    fireEvent.pointerOver(account, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(opener).toHaveAttribute("aria-expanded", "false");

    // The mouse came to press the account: the press is the account's, the menu stays as it was while the mouse rests
    // there, even as it stirs.
    fireEvent.pointerMove(account, { pointerType: "mouse" });
    fireEvent.pointerDown(account, { pointerType: "mouse" });
    fireEvent.pointerUp(account, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    fireEvent.pointerMove(account, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(opener).toHaveAttribute("aria-expanded", "false");

    // Once it left, a mouse moving back onto the rail and resting there opens it, as before.
    fireEvent.pointerOut(account, { pointerType: "mouse", relatedTarget: page });
    act(() => { vi.runOnlyPendingTimers(); });
    fireEvent.pointerOut(page, { pointerType: "mouse", relatedTarget: account });
    fireEvent.pointerMove(account, { pointerType: "mouse" });
    expect(opener).toHaveAttribute("aria-expanded", "false");
    act(() => { vi.runOnlyPendingTimers(); });
    expect(opener).toHaveAttribute("aria-expanded", "true");
  });

  it("closes the menu the keyboard opened when the focus goes to the page, a mouse resting on the rail or not", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    // A mouse rests on the rail without having moved there: it holds nothing open.
    fireEvent.pointerOver(within(rail).getByRole("button", { name: "Recherche rapide" }), { pointerType: "mouse" });
    while (!rail.contains(document.activeElement)) await user.tab();
    expect(opener).toHaveAttribute("aria-expanded", "true");
    act(() => screen.getByRole("button", { name: "Action de la page" }).focus());
    expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the full menu when the keyboard enters the rail, and closes it when the focus leaves", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    while (!rail.contains(document.activeElement)) await user.tab();
    expect(opener).toHaveAttribute("aria-expanded", "true");
    const focused = document.activeElement;

    await user.keyboard("{Escape}");
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(focused).toHaveFocus();

    act(() => opener.focus());
    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "true");
    act(() => screen.getByRole("button", { name: "Action de la page" }).focus());
    expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the full menu on focus only when Tab brings the focus in, never for a focus given back to the rail", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    const account = within(rail).getByRole("button", { name: "Compte de Camille Fictive, CF" });

    // A pencil opens the account; Escape closes it and gives the focus back to its control in the rail.
    await user.pointer({ keys: "[TouchA]", target: account });
    const popup = await screen.findByRole("dialog", { name: "Camille Fictive" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popup).not.toBeInTheDocument());
    expect(account).toHaveFocus();
    expect(opener).toHaveAttribute("aria-expanded", "false");

    // A script moving the focus into the rail (a dialog giving it back) opens nothing either.
    act(() => screen.getByRole("button", { name: "Action de la page" }).focus());
    act(() => within(rail).getByRole("button", { name: "Recherche rapide" }).focus());
    expect(opener).toHaveAttribute("aria-expanded", "false");

    // Tab walking in does.
    act(() => screen.getByRole("button", { name: "Action de la page" }).focus());
    while (!rail.contains(document.activeElement)) await user.tab();
    expect(opener).toHaveAttribute("aria-expanded", "true");
  });

  it("closes the full menu a mouse opened when its popup closes with the mouse away from the rail", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    const account = within(rail).getByRole("button", { name: "Compte de Camille Fictive, CF" });
    await user.hover(account);
    await waitFor(() => expect(opener).toHaveAttribute("aria-expanded", "true"));
    await user.click(account);
    const popup = await screen.findByRole("dialog", { name: "Camille Fictive" });
    // The mouse goes to the popup: the menu stays while the popup stands.
    await user.hover(popup);
    expect(opener).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveAttribute("aria-expanded", "false"));
    expect(account).toHaveFocus();
  });

  it("folds the rail and the sidebar with one button in the status band, which brings them back, its name and focus kept", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard/estimates/list", SIDEBAR_FROM + 4);
    expect(screen.getByRole("navigation", { name: "Pages Affaires" })).toBeVisible();
    const fold = screen.getByRole("button", { name: "Colonnes de gauche" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    const controlled = () => fold.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id));
    expect(controlled()).toEqual([screen.getByRole("banner", { name: "MergeOne" }), expect.any(HTMLElement)]);
    expect(controlled()[1]).toContainElement(screen.getByRole("navigation", { name: "Pages Affaires" }));
    await user.click(fold);

    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages Affaires" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(fold).toHaveAccessibleName("Colonnes de gauche");
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(fold).toHaveFocus();

    await user.click(fold);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Pages Affaires" })).toBeVisible();
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold).toHaveFocus();
  });

  it("offers no fold under 64rem, where the rail is the bottom bar", () => {
    renderShell("/dashboard/estimates/list", RAIL_FROM / 2);
    expect(screen.queryByRole("button", { name: "Colonnes de gauche" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Menu MergeOne" })).not.toBeInTheDocument();
  });

  it("puts every space's pages in reach from 64rem: the rail leads to each space, its sidebar to each of its pages", async () => {
    const user = userEvent.setup();
    // Under 64rem the « Menu » lists every page of every space: what the rail and the sidebars must reach from 64rem.
    renderShell("/dashboard", RAIL_FROM / 2);
    await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
    const pages = within(await screen.findByRole("navigation", { name: "Menu principal" })).getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    cleanup();

    const reached = new Set<string | null>();
    const read = () => {
      const rail = within(screen.getByRole("navigation", { name: "Navigation globale" })).getAllByRole("link");
      const sidebars = screen.queryAllByRole("navigation", { name: /^Pages / }).flatMap((nav) => within(nav).getAllByRole("link"));
      for (const link of [...rail, ...sidebars]) {
        expect(link).toBeVisible();
        reached.add(link.getAttribute("href"));
      }
      return rail.map((link) => link.getAttribute("href")!);
    };
    const spaces = (renderShell("/dashboard", RAIL_FROM), read());
    for (const space of spaces) {
      cleanup();
      renderShell(space, RAIL_FROM);
      read();
    }
    expect(pages.length).toBeGreaterThan(spaces.length);
    for (const page of pages) expect(reached, `${page} is in reach from 64rem`).toContain(page);
  });

  it("starts the columns folded on a plan viewer route; one press shows the rail and the affaire's sections, and the choice holds", async () => {
    const user = userEvent.setup();
    const { navigate } = renderShell(`/dashboard/affaires/${PROJECT}/takeoff`, RAIL_FROM);
    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("navigation", { name: "Navigation de l'affaire" })).toHaveLength(0);
    const fold = screen.getByRole("button", { name: "Colonnes de gauche" });
    expect(fold).toHaveAttribute("aria-expanded", "false");

    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
    const sections = screen.getByRole("navigation", { name: "Navigation de l'affaire" });
    expect(sections).toBeVisible();
    expect(fold.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id)!.contains(sections)))
      .toContain(true);

    // The member chose: another workspace keeps the columns shown, an ordinary page too.
    navigate(`/dashboard/affaires/${PROJECT}/takeoff/0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5`);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
    navigate("/dashboard/estimates/list");
    expect(screen.getByRole("navigation", { name: "Pages Affaires" })).toBeVisible();
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the account and the sign-out in the bottom bar's Menu for a member without a role in the organisation", async () => {
    const user = userEvent.setup();
    const profile = member.profile as { tenant_role: string | null };
    profile.tenant_role = null;
    try {
      renderShell("/dashboard", RAIL_FROM / 2);
      await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
      const menu = await screen.findByRole("dialog", { name: "MergeOne — Menu" });
      expect(within(menu).queryByRole("navigation", { name: "Menu principal" })).not.toBeInTheDocument();
      const account = within(menu).getByRole("region", { name: "Compte" });
      expect(within(account).getByRole("link", { name: "Mon profil" })).toHaveAttribute("href", "/dashboard/profile");
      expect(within(account).getByRole("button", { name: "Se déconnecter" })).toBeInTheDocument();
    } finally {
      profile.tenant_role = "admin";
    }
  });

  const AFFAIRE_TRAIL = [
    { label: "Affaires", href: "/dashboard/affaires" },
    { label: "Résidence fictive", href: `/dashboard/affaires/${PROJECT}` },
    { label: "Points à traiter" },
  ];

  it.each([
    ["a wide screen", () => SIDEBAR_FROM + 10],
    ["a narrow laptop", () => RAIL_FROM],
  ])("shows the page's trail once in the status bar on %s, its parents leading back", async (_, width) => {
    renderShell(`/dashboard/affaires/${PROJECT}`, width(), <Breadcrumbs items={AFFAIRE_TRAIL} />);
    const status = screen.getByRole("contentinfo");
    const trail = within(status).getByRole("navigation", { name: "Fil d'Ariane" });
    expect(await within(trail).findByText("Points à traiter")).toHaveAttribute("aria-current", "page");
    expect(within(trail).getByRole("link", { name: "Affaires" })).toHaveAttribute("href", "/dashboard/affaires");
    expect(within(trail).getByRole("link", { name: "Résidence fictive" })).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}`);
    // The page's own copy gives way: one trail.
    expect(screen.getAllByRole("navigation", { name: "Fil d'Ariane" })).toHaveLength(1);
  });

  it("leaves the trail to the page on a phone, where the status bar ends the page", async () => {
    renderShell(`/dashboard/affaires/${PROJECT}`, RAIL_FROM / 2, <Breadcrumbs items={AFFAIRE_TRAIL} />);
    await within(screen.getByRole("contentinfo")).findByRole("button", { name: "Afficher les raccourcis clavier" });
    expect(within(screen.getByRole("contentinfo")).queryByRole("navigation", { name: "Fil d'Ariane" })).not.toBeInTheDocument();
    const trails = screen.getAllByRole("navigation", { name: "Fil d'Ariane" });
    expect(trails).toHaveLength(1);
    expect(within(screen.getByRole("main")).getByRole("navigation", { name: "Fil d'Ariane" })).toBe(trails[0]);
  });

  it("shows an affaire's sections once from 64rem, in the affaire's column, and never in the page", async () => {
    const user = userEvent.setup();
    const route = { projectId: PROJECT, onHub: false, current: "dossier" as const, currentIsPage: false };
    renderShell(`/dashboard/affaires/${PROJECT}/plans`, RAIL_FROM,
      <AffaireSectionRow navigation={affairePageNavigation({ route, showTakeoff: true, title: "Résidence fictive" })} />);
    const sections = screen.getAllByRole("navigation", { name: "Navigation de l'affaire" });
    expect(sections).toHaveLength(1);
    expect(sections[0].closest("#app-sidebar")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Toutes les affaires" })).toBeVisible();

    // Folded, the column leaves and no list of the sections comes into the page.
    await user.click(screen.getByRole("button", { name: "Colonnes de gauche" }));
    expect(screen.queryAllByRole("navigation", { name: "Navigation de l'affaire" })).toHaveLength(0);
  });
});
