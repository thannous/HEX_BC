import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

// Where the « Menu » leaves for the rail, and where a space's sidebar opens by itself.
const RAIL_FROM = thresholdOf(/^\.narrowOnly$/);
const SIDEBAR_FROM = thresholdOf(/^\.root\[data-sidebar="auto"\] \.sidebar$/);
let removeRules = () => undefined as void;
const originalMatchMedia = window.matchMedia;

function renderShell(pathname: string, widthRem: number, children: React.ReactNode = <h1>Page fictive</h1>) {
  state.pathname = pathname;
  setWidth(widthRem);
  removeRules = applyShellRules(widthRem);
  return render(
    <DashboardShell appBuildId={null} appVersion="0.0.0" displayName="Camille Fictive" tenantName="Organisation fictive">
      {children}
    </DashboardShell>,
  );
}

beforeEach(() => { state.pathname = "/dashboard"; });
afterEach(() => {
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
    const opener = within(rail).getByRole("button", { name: "Ouvrir le menu" });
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

  it("keeps the full menu a mouse opened by resting on the « M » when it is then pressed, and pins it there", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const opener = screen.getByRole("button", { name: "Ouvrir le menu" });
    await user.hover(opener);
    await waitFor(() => expect(opener).toHaveAttribute("aria-expanded", "true"));

    await user.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "true");
    // Pinned: the mouse leaving no longer closes it.
    await user.unhover(opener);
    // eslint-disable-next-line mergeone/no-fixed-delay -- the subject: the close grace (0 ms without the tokens) has passed.
    await act(() => new Promise((done) => setTimeout(done, 10)));
    expect(opener).toHaveAttribute("aria-expanded", "true");
    // A second press closes it.
    await user.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the full menu when the keyboard enters the rail, and closes it when the focus leaves", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard", SIDEBAR_FROM + 4, <button type="button">Action de la page</button>);
    const rail = screen.getByRole("banner", { name: "MergeOne" });
    const opener = within(rail).getByRole("button", { name: "Ouvrir le menu" });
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

  it("folds the rail and the sidebar from the rail's foot, and the same button brings them back, the focus kept on it", async () => {
    const user = userEvent.setup();
    renderShell("/dashboard/estimates/list", SIDEBAR_FROM + 4);
    expect(screen.getByRole("navigation", { name: "Pages Affaires" })).toBeVisible();
    const fold = screen.getByRole("button", { name: "Replier les colonnes" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    await user.click(fold);

    expect(screen.queryByRole("banner", { name: "MergeOne" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages Affaires" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(fold).toHaveAccessibleName("Déplier les colonnes");
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(fold).toHaveFocus();

    await user.click(fold);
    expect(screen.getByRole("banner", { name: "MergeOne" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Pages Affaires" })).toBeVisible();
    expect(fold).toHaveAccessibleName("Replier les colonnes");
    expect(fold).toHaveFocus();
  });

  it("offers no fold under 64rem, where the rail is the bottom bar", () => {
    renderShell("/dashboard/estimates/list", RAIL_FROM / 2);
    expect(screen.queryByRole("button", { name: "Replier les colonnes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ouvrir le menu" })).not.toBeInTheDocument();
  });

  const AFFAIRE_TRAIL = [
    { label: "Affaires", href: "/dashboard/affaires" },
    { label: "Résidence fictive", href: `/dashboard/affaires/${PROJECT}` },
    { label: "Points à traiter" },
  ];

  it.each([
    ["a wide screen", () => SIDEBAR_FROM + 10],
    ["a narrow laptop", () => (RAIL_FROM + SIDEBAR_FROM) / 2],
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

  it("shows an affaire's sections once between 64rem and 80rem, in the affaire's column, and never in the page", async () => {
    const user = userEvent.setup();
    const route = { projectId: PROJECT, onHub: false, current: "dossier" as const, currentIsPage: false };
    renderShell(`/dashboard/affaires/${PROJECT}/plans`, (RAIL_FROM + SIDEBAR_FROM) / 2,
      <AffaireSectionRow navigation={affairePageNavigation({ route, showTakeoff: true, title: "Résidence fictive" })} />);
    const sections = screen.getAllByRole("navigation", { name: "Navigation de l'affaire" });
    expect(sections).toHaveLength(1);
    expect(sections[0].closest("#app-sidebar")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Toutes les affaires" })).toBeVisible();

    // Folded, the column leaves and no list of the sections comes into the page.
    await user.click(screen.getByRole("button", { name: "Replier les colonnes" }));
    expect(screen.queryAllByRole("navigation", { name: "Navigation de l'affaire" })).toHaveLength(0);
  });
});
