import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import postcss, { type AtRule } from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/dashboard", widthRem: 90, enteringEditor: false, followed: [] as string[] }));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
// A plain anchor that records the links a click would follow (those its handler did not hold back), and stays.
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  useEditorNavigationPending: () => state.enteringEditor,
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: unknown }) => {
    const { onNavigate: _followed, ...anchor } = props;
    void _followed;
    return <a data-prefetch={String(prefetch)} {...anchor} onClick={(event) => {
      anchor.onClick?.(event);
      if (!event.defaultPrevented) state.followed.push(anchor.href ?? "");
      event.preventDefault();
    }} />;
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

beforeEach(() => {
  localStorage.setItem("mergeone:menu-labels", "hidden");
  state.pathname = "/dashboard";
  state.followed = [];
  state.enteringEditor = false;
});
afterEach(() => {
  vi.useRealTimers();
  removeRules();
  window.matchMedia = originalMatchMedia;
});

it("makes only the previous page inert until the editor is ready", () => {
  const view = renderShell("/dashboard/affaires", SIDEBAR_FROM + 4);
  expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  state.enteringEditor = true;
  view.rerender(shell(<h1>Affaire</h1>));
  expect(screen.getByRole("main")).toHaveAttribute("inert");
  expect(screen.getByRole("navigation", { name: "Navigation globale" }).closest("[inert]")).toBeNull();
  state.enteringEditor = false;
  view.navigate("/dashboard/estimates/636807e5-2fa2-4efb-925a-da579a10ab72/edit");
  expect(screen.getByRole("main")).not.toHaveAttribute("inert");
});

describe("Planning et heures", () => {
  it.each(["admin", "engineer", "director", "viewer"])("shows the right entry on both menus for %s", async role => {
    member.profile.tenant_role = role;
    const user = userEvent.setup();
    function check(nav: HTMLElement) {
      const link = within(nav).queryByRole("link", { name: "Planning et heures" });
      if (role === "admin") {
        expect(link).toHaveAttribute("href", "/dashboard/planning");
      } else {
        expect(link).toBeNull();
        expect(within(nav).getByRole("button", { name: /Planning et heures.*À venir/ })).toBeDisabled();
      }
    }
    try {
      renderShell("/dashboard", SIDEBAR_FROM + 4);
      check(screen.getByRole("navigation", { name: "Navigation globale" }));
      cleanup();
      renderShell("/dashboard", RAIL_FROM / 2);
      await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
      check(await screen.findByRole("navigation", { name: "Menu principal" }));
    } finally {
      member.profile.tenant_role = "admin";
    }
  });
});

describe("the shell without a header", () => {
  it("holds the new affaire, the affaire's way back and sections, the spaces and the account in the bottom bar's Menu", async () => {
    const user = userEvent.setup();
    renderShell(`/dashboard/affaires/${PROJECT}/plans`, RAIL_FROM / 2);
    const bar = screen.getByRole("banner", { name: "MergeOne" });
    // The bar keeps the brand, the search and the Menu; the rest is in the Menu.
    expect(within(bar).getByRole("link", { name: "MergeOne — Accueil" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "Rechercher" })).toBeVisible();
    expect(within(bar).queryByRole("navigation", { name: "Navigation globale" })).not.toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /^Compte de / })).not.toBeInTheDocument();

    const opener = within(bar).getByRole("button", { name: "Ouvrir le menu principal" });
    expect(opener).toHaveTextContent("Menu");
    await user.click(opener);
    const menu = await screen.findByRole("dialog", { name: "MergeOne — Menu" });
    expect(within(menu).getByRole("button", { name: "Fermer le menu" })).toHaveFocus();
    expect(within(menu).queryByRole("link", { name: "Nouvelle affaire" })).not.toBeInTheDocument();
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

  it("puts the account and the spaces in the rail from 64rem, no page action, the Menu out of sight", () => {
    renderShell("/dashboard/estimates/list", SIDEBAR_FROM + 4);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    expect(within(rail).getByRole("navigation", { name: "Navigation globale" })).toBeVisible();
    // « Accueil » is the first space: the « M » opens the menu rather than leading home.
    expect(within(within(rail).getByRole("navigation", { name: "Navigation globale" })).getAllByRole("link")[0]).toHaveAccessibleName("Accueil");
    expect(within(rail).queryByRole("link", { name: "MergeOne — Accueil" })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("link", { name: "Nouvelle affaire" })).not.toBeInTheDocument();
    const search = within(rail).getByRole("button", { name: "Rechercher" });
    expect(search).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
    expect(within(search).getByText("Rechercher")).toBeVisible();
    expect(within(rail).getByRole("button", { name: "Compte de CF Camille Fictive" })).toBeVisible();
    expect(within(rail).getByRole("button", { name: "Se déconnecter" })).toBeVisible();
    expect(within(rail).queryByRole("button", { name: "Ouvrir le menu principal" })).not.toBeInTheDocument();
    // The status bar begins with the product's name, as text.
    const status = screen.getByRole("contentinfo");
    expect(within(status).getByText("MergeOne")).toBeVisible();
    expect(within(status).getByText("MergeOne").closest("a")).toBeNull();
  });

  it("shows labels on a first visit and remembers an explicit collapse", () => {
    localStorage.removeItem("mergeone:menu-labels");
    renderShell("/dashboard", SIDEBAR_FROM + 4);
    const menu = screen.getByRole("button", { name: "Menu MergeOne" });
    expect(menu).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("mergeone:menu-labels")).toBe("hidden");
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
    const account = screen.getByRole("button", { name: "Compte de CF Camille Fictive" });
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
    fireEvent.pointerOver(within(rail).getByRole("button", { name: "Rechercher" }), { pointerType: "mouse" });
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
    expect(opener).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the full menu on focus only when Tab brings the focus in, never for a focus given back to the rail", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Menu MergeOne" });
    const account = within(rail).getByRole("button", { name: "Compte de CF Camille Fictive" });

    // A pencil opens the account; Escape closes it and gives the focus back to its control in the rail.
    await user.pointer({ keys: "[TouchA]", target: account });
    const popup = await screen.findByRole("dialog", { name: "Camille Fictive" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popup).not.toBeInTheDocument());
    expect(account).toHaveFocus();
    expect(opener).toHaveAttribute("aria-expanded", "false");

    // A script moving the focus into the rail (a dialog giving it back) opens nothing either.
    act(() => screen.getByRole("button", { name: "Action de la page" }).focus());
    act(() => within(rail).getByRole("button", { name: "Rechercher" }).focus());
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
    const account = within(rail).getByRole("button", { name: "Compte de CF Camille Fictive" });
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

  it("folds the rail and the affaire's column with one button in the status band, which brings them back, its name and focus kept", async () => {
    const user = userEvent.setup();
    renderShell(`/dashboard/affaires/${PROJECT}`, SIDEBAR_FROM + 4);
    const sections = () => screen.queryByRole("navigation", { name: "Navigation de l'affaire" });
    expect(sections()).toBeVisible();
    const fold = screen.getByRole("button", { name: "Colonnes de gauche" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    const controlled = () => fold.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id));
    expect(controlled()).toEqual([screen.getByRole("banner", { name: "MergeOne" }), expect.any(HTMLElement)]);
    expect(controlled()[1]).toContainElement(sections());
    await user.click(fold);

    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(sections()).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(fold).toHaveAccessibleName("Colonnes de gauche");
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(fold).toHaveFocus();

    await user.click(fold);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
    expect(sections()).toBeVisible();
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold).toHaveFocus();
  });

  it("leaves a space's pages to the rail from 64rem: no second column lists them, and the fold folds the rail alone", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard/estimates/list", SIDEBAR_FROM + 4);
    expect(document.getElementById("app-sidebar")).toBeNull();
    expect(screen.queryAllByRole("navigation").map((nav) => nav.getAttribute("aria-label"))).not.toContain("Pages Affaires");
    const fold = screen.getByRole("button", { name: "Colonnes de gauche" });
    expect(fold.getAttribute("aria-controls")!.split(" ").map((id) => document.getElementById(id)))
      .toEqual([screen.getByRole("banner", { name: "MergeOne" })]);
    await user.click(fold);
    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    await user.click(fold);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
  });

  it("offers no fold under 64rem, where the rail is the bottom bar", () => {
    renderShell("/dashboard/estimates/list", RAIL_FROM / 2);
    expect(screen.queryByRole("button", { name: "Colonnes de gauche" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Menu MergeOne" })).not.toBeInTheDocument();
  });

  it("puts every space's pages in reach from 64rem: the rail leads to each space, and shows each one's pages", async () => {
    const user = userEvent.setup();
    // Under 64rem the « Menu » lists every page of every space: what the rail must reach from 64rem.
    renderShell("/dashboard", RAIL_FROM / 2);
    await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
    const pages = within(await screen.findByRole("navigation", { name: "Menu principal" })).getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    cleanup();

    renderShell("/dashboard", RAIL_FROM);
    const reached = new Set<string | null>();
    const spaces = within(screen.getByRole("navigation", { name: "Navigation globale" })).getAllByRole("link");
    for (const space of spaces) {
      expect(space).toBeVisible();
      reached.add(space.getAttribute("href"));
      if (space.closest("[id^='app-rail-space-']") === null) continue;
      // A space with several pages: a press of a finger shows them.
      await waitFor(() => expect(space).toHaveAttribute("aria-expanded", "false"));
      await user.pointer({ keys: "[TouchA]", target: space });
      const group = document.getElementById(space.getAttribute("aria-controls")!)!;
      for (const link of within(group).getAllByRole("link")) {
        expect(link).toBeVisible();
        reached.add(link.getAttribute("href"));
      }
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
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeVisible();
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it.each(["director", "engineer", "viewer"])("marks Finance as coming soon without a link for %s", async (role) => {
    const user = userEvent.setup();
    const profile = member.profile;
    profile.tenant_role = role;
    try {
      const desktop = renderShell("/dashboard", RAIL_FROM * 2);
      expect(screen.getByRole("button", { name: /Finance.*À venir/ })).toBeDisabled();
      expect(screen.queryByRole("link", { name: "Finance" })).not.toBeInTheDocument();
      desktop.unmount();
      renderShell("/dashboard", RAIL_FROM / 2);
      await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
      const menu = await screen.findByRole("dialog", { name: "MergeOne — Menu" });
      expect(within(menu).getByRole("button", { name: /Finance.*À venir/ })).toBeDisabled();
      expect(within(menu).queryByRole("link", { name: "Finance" })).not.toBeInTheDocument();
    } finally {
      profile.tenant_role = "admin";
    }
  });

  it("opens Finance from the rail for the company admin", () => {
    renderShell("/dashboard", RAIL_FROM * 2);
    expect(screen.getByRole("link", { name: "Finance" })).toHaveAttribute("href", "/dashboard/finance");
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

  // The trail is the page's own, at its top, at every width: the status bar shows none, nor hides the page's.
  it.each([
    ["a wide screen", () => SIDEBAR_FROM + 10],
    ["a narrow laptop", () => RAIL_FROM],
    ["a phone", () => RAIL_FROM / 2],
  ])("leaves the trail to the page on %s, the status bar keeping its shortcuts and its version", async (_, width) => {
    renderShell(`/dashboard/affaires/${PROJECT}`, width(), <Breadcrumbs items={AFFAIRE_TRAIL} />);
    const status = screen.getByRole("contentinfo");
    expect(await within(status).findByRole("button", { name: "Afficher les raccourcis clavier" })).toBeInTheDocument();
    expect(within(status).getByRole("note", { name: /^Version de l'application/ })).toBeInTheDocument();
    expect(within(status).queryByRole("navigation")).not.toBeInTheDocument();
    const trails = screen.getAllByRole("navigation", { name: "Fil d'Ariane" });
    expect(trails).toHaveLength(1);
    expect(within(screen.getByRole("main")).getByRole("navigation", { name: "Fil d'Ariane" })).toBe(trails[0]);
  });

  it("shows an affaire's sections once from 64rem, in the affaire's column, and never in the page", async () => {
    const user = userEvent.setup();
    const route = { projectId: PROJECT, onHub: false, current: "dossier" as const, currentIsPage: false };
    renderShell(`/dashboard/affaires/${PROJECT}/plans`, RAIL_FROM,
      <AffaireSectionRow navigation={affairePageNavigation({ route, showTakeoff: true })} />);
    const sections = screen.getAllByRole("navigation", { name: "Navigation de l'affaire" });
    expect(sections).toHaveLength(1);
    expect(sections[0].closest("#app-sidebar")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Toutes les affaires" })).toBeVisible();

    // Folded, the column leaves and no list of the sections comes into the page.
    await user.click(screen.getByRole("button", { name: "Colonnes de gauche" }));
    expect(screen.queryAllByRole("navigation", { name: "Navigation de l'affaire" })).toHaveLength(0);
  });
});

describe("a space's pages beside the rail, from 64rem", () => {
  const spaceLink = (name: string) => within(screen.getByRole("navigation", { name: "Navigation globale" })).getByRole("link", { name });
  const pagesOf = (name: string) => screen.queryByRole("group", { name });
  /** The space's pages come after the shell (a lazy chunk): its link says when they are there to show. */
  const ready = (name: string) => waitFor(() => expect(spaceLink(name)).toHaveAttribute("aria-expanded", "false"));
  /** The mouse leaving a space (its link and its pages) for another element. */
  const leave = (name: string) => fireEvent.pointerLeave(spaceLink(name).parentElement!, { pointerType: "mouse" });

  it("shows a space's pages to a mouse resting on it, the page on screen marked, and follows it from space to space", async () => {
    renderShell("/dashboard/prices", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    await ready("Outils");
    // The rail's own delays, on a clock the test moves.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tools = spaceLink("Outils");
    expect(pagesOf("Outils")).not.toBeInTheDocument();

    // A mouse the page rendered under shows nothing until it moves; resting there shows the pages.
    fireEvent.pointerOver(tools, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    fireEvent.pointerMove(tools, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    const pages = pagesOf("Outils")!;
    expect(pages).toBeVisible();
    expect(tools).toHaveAttribute("aria-expanded", "true");
    expect(tools).toHaveAttribute("aria-controls", pages.id);
    expect(within(pages).getAllByRole("link").map((link) => link.textContent)).toEqual(["Référentiel", "Tarifs", "Performances"]);
    expect(within(pages).getByRole("link", { name: "Tarifs" })).toHaveAttribute("aria-current", "page");
    expect(within(pages).getByRole("link", { name: "Référentiel" })).not.toHaveAttribute("aria-current");
    // The rail's full menu opened with them, as for any rest on the rail.
    expect(screen.getByRole("button", { name: "Menu MergeOne" })).toHaveAttribute("aria-expanded", "true");

    // The mouse goes to them: they stay.
    fireEvent.pointerMove(within(pages).getByRole("link", { name: "Tarifs" }), { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Outils")).toBeVisible();

    // Resting on another space with several pages shows that one's instead.
    leave("Outils");
    fireEvent.pointerMove(spaceLink("Validation"), { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    expect(within(pagesOf("Validation")!).getAllByRole("link").map((link) => link.textContent)).toEqual(["Approbations", "Cockpit direction"]);

    // Leaving for the page closes them once the grace has passed; coming back within it keeps them.
    leave("Validation");
    fireEvent.pointerMove(spaceLink("Validation"), { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Validation")).toBeVisible();
    leave("Validation");
    expect(pagesOf("Validation")).toBeVisible();
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Validation")).not.toBeInTheDocument();
  });

  it("leads a mouse click on a space to its first page, and a click on one of its pages to that page", async () => {
    const { navigate } = renderShell("/dashboard", SIDEBAR_FROM + 4);
    await ready("Outils");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tools = spaceLink("Outils");
    fireEvent.pointerMove(tools, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    const performances = within(pagesOf("Outils")!).getByRole("link", { name: "Performances" });
    fireEvent.pointerDown(performances, { pointerType: "mouse" });
    fireEvent.click(performances);
    expect(state.followed).toEqual(["/dashboard/analytics"]);
    navigate("/dashboard/analytics");
    expect(pagesOf("Outils")).not.toBeInTheDocument();

    fireEvent.pointerDown(tools, { pointerType: "mouse" });
    fireEvent.click(tools);
    expect(state.followed).toEqual(["/dashboard/analytics", "/dashboard/products"]);
    // The press spent the mouse's opening: resting there shows nothing until it leaves the space.
    fireEvent.pointerMove(tools, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    leave("Outils");
    fireEvent.pointerMove(tools, { pointerType: "mouse" });
    act(() => { vi.runOnlyPendingTimers(); });
    expect(pagesOf("Outils")).toBeVisible();
  });

  it("shows a space's pages at a first press of a finger or a pencil, and follows the link at the second", async () => {
    const user = userEvent.setup();
    const { navigate } = renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    await ready("Outils");
    const tools = spaceLink("Outils");

    await user.pointer({ keys: "[TouchA]", target: tools });
    expect(state.followed).toEqual([]);
    expect(pagesOf("Outils")).toBeVisible();
    expect(tools).toHaveAttribute("aria-expanded", "true");
    // The rail's full menu stays as it was: the press was the space's.
    expect(screen.getByRole("button", { name: "Menu MergeOne" })).toHaveAttribute("aria-expanded", "false");

    // A press on another space shows its pages instead; a press on the page closes them.
    await user.pointer({ keys: "[TouchA]", target: spaceLink("Affaires") });
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    expect(within(pagesOf("Affaires")!).getByRole("link", { name: "Chiffrages" })).toBeVisible();
    await user.pointer({ keys: "[TouchA]", target: screen.getByRole("button", { name: "Action de la page" }) });
    expect(pagesOf("Affaires")).not.toBeInTheDocument();

    await user.pointer({ keys: "[TouchA]", target: tools });
    await user.pointer({ keys: "[TouchA]", target: tools });
    expect(state.followed).toEqual(["/dashboard/products"]);
    // The new page closes them; a first press shows them again, a press on a page follows it.
    navigate("/dashboard/products");
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    await user.pointer({ keys: "[TouchA]", target: tools });
    expect(state.followed).toEqual(["/dashboard/products"]);
    await user.pointer({ keys: "[TouchA]", target: within(pagesOf("Outils")!).getByRole("link", { name: "Tarifs" }) });
    expect(state.followed).toEqual(["/dashboard/products", "/dashboard/prices"]);
  });

  it("shows a space's pages to Tab, walks into them with Tab or the arrows, and closes them on Escape before the full menu", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    await ready("Outils");
    const opener = screen.getByRole("button", { name: "Menu MergeOne" });
    const tools = spaceLink("Outils");
    while (document.activeElement !== tools) await user.tab();
    expect(opener).toHaveAttribute("aria-expanded", "true");
    const pages = pagesOf("Outils")!;
    expect(pages).toBeVisible();
    // The focus stays on the space; the next Tab is its first page.
    expect(tools).toHaveFocus();
    await user.tab();
    expect(within(pages).getByRole("link", { name: "Référentiel" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(pages).getByRole("link", { name: "Tarifs" })).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(within(pages).getByRole("link", { name: "Performances" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(tools).toHaveFocus();
    expect(pages).toBeVisible();
    await user.keyboard("{ArrowRight}");
    expect(within(pages).getByRole("link", { name: "Référentiel" })).toHaveFocus();

    // Escape closes the pages and gives the focus back to the space; the next Escape closes the full menu.
    await user.keyboard("{Escape}");
    expect(pagesOf("Outils")).not.toBeInTheDocument();
    expect(tools).toHaveFocus();
    expect(opener).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(tools).toHaveFocus();

    // → shows them from the space again, its first page focused; Tab past the last one goes on to the next space.
    await user.keyboard("{ArrowRight}");
    expect(within(pagesOf("Outils")!).getByRole("link", { name: "Référentiel" })).toHaveFocus();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(spaceLink("Administration")).toHaveFocus();
    expect(pagesOf("Outils")).not.toBeInTheDocument();
  });

  it("keeps a space with one page a plain link, and shows no space's pages under 64rem", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4);
    await ready("Outils");
    const orders = spaceLink("Commandes");
    expect(orders).not.toHaveAttribute("aria-expanded");
    await user.pointer({ keys: "[TouchA]", target: orders });
    expect(state.followed).toEqual(["/dashboard/orders"]);
    expect(screen.queryAllByRole("group").filter((group) => group.id.startsWith("app-rail-space-"))).toEqual([]);
    cleanup();

    // Under 64rem the « Menu » lists every space's pages: the rail's spaces are out of sight, so are their pages.
    renderShell("/dashboard", RAIL_FROM / 2);
    expect(screen.queryByRole("navigation", { name: "Navigation globale" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ouvrir le menu principal" }));
    const menu = await screen.findByRole("navigation", { name: "Menu principal" });
    for (const name of ["Référentiel", "Tarifs", "Performances"]) expect(within(menu).getByRole("link", { name })).toBeVisible();
    expect(screen.queryByRole("group", { name: "Outils" })).not.toBeInTheDocument();
  });
});
