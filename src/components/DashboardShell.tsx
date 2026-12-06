"use client";

import { useUiLanguage } from "@/components/i18n/ui-copy";
import { LanguagePicker } from "@/components/i18n/LanguagePicker";

import dynamic from "next/dynamic";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { SignOutButton } from "@/components/SignOutButton";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { useUserContext } from "@/lib/auth/user-context";
import { AnalysisProgressIndicator } from "@/components/dashboard/AnalysisProgressIndicator";
import { WorkspaceGlobalNavigation } from "@/components/dashboard/WorkspaceGlobalNavigation";
import { APP_SIDEBAR_ID, AppSidebar, PageNavigationMenuGroup, spaceNavigation } from "@/components/shell/AppSidebar";
import { AppTrail } from "@/components/shell/AppTrail";
import { PageAloneProvider, usePageAloneHost } from "@/components/shell/page-alone";
import { PageNavigationProvider, usePageNavigationHost } from "@/components/shell/page-navigation";
import { PageStatusProvider, usePageStatusHost } from "@/components/shell/page-status";
import { PageTrailProvider, usePageTrailHost, type PageTrailItem } from "@/components/shell/page-trail";
import { useHeaderHiddenOnScroll } from "@/components/shell/useHeaderHiddenOnScroll";
import { AddressNavigation, hasAddressNavigation } from "@/components/shell/page-navigation-from-address";
import { AppStatusBar } from "@/components/shell/AppStatusBar";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { useIsApplePlatform } from "@/hooks/useIsApplePlatform";
import { takeoffMayBeEnabled, useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { useIsWideViewport } from "@/hooks/useIsTablet";
import { useUiMode } from "@/hooks/useUiMode";
import { buildNavGroups } from "@/lib/navigation/build-nav-groups";
import { activeDashboardNavItem, isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { hasOwnNavigationRoute, isPlanViewerRoute, isProductionWorkspaceRoute, isToolWorkspaceRoute } from "@/lib/navigation/dashboard-navigation-mode";
import { cn } from "@/lib/utils";
import type { PageNavigation } from "@/components/shell/page-navigation";
import { PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon } from "lucide-react";

import styles from "./DashboardShell.module.css";

const KeyboardShortcutsModal = dynamic(
  () => import("@/components/navigation/KeyboardShortcutsModal").then((module) => module.KeyboardShortcutsModal),
  { ssr: false },
);

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase());
  }
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(
    target.closest(
      "[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']",
    ),
  );
}

const WorkbookImportWorkspace = dynamic(() => import("@/components/products/costing-workbook/WorkbookImportWorkspace"), { ssr: false });

const ANALYSIS_PROGRESS_START_DELAY_MS = 500;

function DeferredAnalysisProgress({ tenantId, userId, active }: { tenantId: string; userId: string; active: boolean }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Let the initial page, including streamed controls, hydrate before
    // starting the background poll.
    const defer = () => { timer = setTimeout(() => setReady(true), ANALYSIS_PROGRESS_START_DELAY_MS); };
    if (document.readyState === "complete") defer();
    else window.addEventListener("load", defer, { once: true });
    return () => {
      window.removeEventListener("load", defer);
      clearTimeout(timer);
    };
  }, []);

  return <AnalysisProgressIndicator tenantId={tenantId} userId={userId} active={active} pollingEnabled={ready} />;
}

/** Opens the quick search the way its shortcut does: CommandPaletteLoader listens to Ctrl/⌘+K. */
function openCommandPalette() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
}

const NEW_AFFAIRE_HREF = "/dashboard/affaires/new";
// These pages carry « Nouvelle affaire » as their own main action: the header does not repeat it there.
const PAGES_OFFERING_NEW_AFFAIRE = new Set(["/dashboard", "/dashboard/affaires", NEW_AFFAIRE_HREF]);

function buildInitials(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "..";
  const parts = trimmed.split(" ").filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}


export function DashboardShell({
  appBuildId,
  appVersion,
  children,
  displayName,
  tenantName = null,
}: Readonly<{
  appBuildId: string | null;
  appVersion: string;
  children: React.ReactNode;
  displayName: string;
  /** Active organisation, shown next to the product name. */
  tenantName?: string | null;
}>) {
  const pathname = usePathname();
  const assistant = useDashboardAssistant();
  const hasAssistant = assistant !== null;
  const showWorkbook = hasAssistant && pathname === "/dashboard/products/import-workbook";
  const [workbookVisited, setWorkbookVisited] = useState(showWorkbook);
  useEffect(() => { if (showWorkbook) setWorkbookVisited(true); }, [showWorkbook]);
  const isProductionWorkspace = isProductionWorkspaceRoute(pathname);
  const isToolWorkspace = isToolWorkspaceRoute(pathname);
  const userInitials = buildInitials(displayName);
  const { enabled: isSidebarFlagIndicatorEnabled } = useFeatureFlag(
    "FEATURE_FLAGS_SIDEBAR_INDICATOR"
  );
  const { status: takeoffStatus, enabled: isTakeoffEnabled } = useTakeoffEnabled();
  const { setMode, isExpert } = useUiMode();
  const { profile, tenantId } = useUserContext();
  const tenantRole = profile?.tenant_role ?? null;
  const [compactMenuOpen, setCompactMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // null follows the screen: open from 80rem, closed on a workspace. A choice holds until the member changes it.
  const [sidebarChoice, setSidebarChoice] = useState<"open" | "closed" | null>(null);
  const isWideViewport = useIsWideViewport();
  const isApplePlatform = useIsApplePlatform();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuCloseButtonRef = useRef<HTMLButtonElement>(null);
  const shortcutTrigger = useRef<HTMLElement | null>(null);
  const restoreFocusOnCloseRef = useRef(true);
  const mainContentRef = useRef<HTMLElement>(null);
  const previousPathnameRef = useRef(pathname);

  const shortcutContext = useMemo(() => {
    if (/\/dashboard\/estimates\/[^/]+\/edit/.test(pathname)) return "editor" as const;
    if (/\/dashboard\/affaires\/[^/]+\/takeoff(?:\/|$)/.test(pathname)) return "takeoff" as const;
    return "navigation" as const;
  }, [pathname]);

  const density = useMemo(() => {
    if (/\/estimates\/[^/]+/.test(pathname)) {
      return "compact" as const;
    }
    return "comfortable" as const;
  }, [pathname]);

  const openShortcuts = useCallback(() => {
    shortcutTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setShortcutsOpen(true);
  }, []);

  function changeShortcutsOpen(open: boolean) {
    setShortcutsOpen(open);
    if (!open) requestAnimationFrame(() => shortcutTrigger.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (compactMenuOpen || shortcutsOpen) return;
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTextEditingTarget(e.target)) return;
      e.preventDefault();
      openShortcuts();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [compactMenuOpen, openShortcuts, shortcutsOpen]);

  function closeMenu(restoreFocus: boolean) {
    restoreFocusOnCloseRef.current = restoreFocus;
    setCompactMenuOpen(false);
  }

  // A section switched in place keeps the address' path: focus goes to what the section shows, as on a page change.
  function focusSwitchedSection() {
    window.requestAnimationFrame(() => mainContentRef.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    if (previousPathnameRef.current === pathname) {
      return;
    }

    previousPathnameRef.current = pathname;
    restoreFocusOnCloseRef.current = false;
    setCompactMenuOpen(false);
    window.requestAnimationFrame(() => {
      mainContentRef.current?.focus({ preventScroll: true });
    });
  }, [pathname]);

  const { text: uiText } = useUiLanguage();
  const navGroups = useMemo(
    () =>
      buildNavGroups({
        pathname,
        role: tenantRole,
        uiMode: isExpert ? "expert" : "simplified",
        featureFlags: {
          takeoffEnabled: takeoffStatus === "ready" && isTakeoffEnabled,
        },
      }).map(group => ({
        ...group,
        label: uiText(group.label),
        items: group.items.filter(item => item.href !== "/dashboard/notifications").map(item => ({
          ...item,
          sourceLabel: item.label,
          label: uiText(item.label),
          description: item.description && uiText(item.description),
          title: item.title && uiText(item.title),
        })),
      })),
    [pathname, tenantRole, isExpert, takeoffStatus, isTakeoffEnabled, uiText]
  );


  const activeItem = activeDashboardNavItem(navGroups.flatMap(group => group.items), pathname);
  const activeGroup = navGroups.find(group => activeItem && group.items.includes(activeItem)) ?? null;
  // A space with one page has nothing for the sidebar to list that the rail does not already lead to.
  const sidebarGroup = activeGroup && activeGroup.items.length > 1 ? activeGroup : null;
  // A page split into sections (the affaire) puts them in the sidebar in place of the space's pages: the one it
  // registered, or the same items read from the address until it has. The page hands them over through a setter
  // that never changes, so the page's own tree never re-renders, nor rehydrates, when they change.
  const pageNavigationHost = usePageNavigationHost();
  const hasPageNavigation = hasAddressNavigation(pathname);
  const takeoffMayBeOn = takeoffMayBeEnabled({ status: takeoffStatus, enabled: isTakeoffEnabled });
  const addressMember = useMemo(() => ({ takeoffEnabled: takeoffMayBeOn, role: tenantRole }), [takeoffMayBeOn, tenantRole]);
  const addressNavigation = (children: (navigation: PageNavigation) => React.ReactNode) => (
    <AddressNavigation member={addressMember} registrations={pageNavigationHost.registrations}>{children}</AddressNavigation>
  );
  const hasSidebar = hasPageNavigation || sidebarGroup !== null;
  // The header's trail: the one the page handed over, or, until it has (and on a page that has none), where the
  // address stands in the navigation.
  const pageTrailHost = usePageTrailHost();
  const shellRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  useHeaderHiddenOnScroll(shellRef, headerRef, pathname);
  const navigationTrail = useMemo<PageTrailItem[]>(() => {
    if (!activeItem) return [];
    const onPage = isDashboardNavPage(pathname, activeItem.href, activeItem.navId);
    const [first] = activeGroup?.items ?? [];
    const space = activeGroup && activeGroup.items.length > 1 && activeGroup.label !== activeItem.label
      ? [{ label: activeGroup.label, ...(first && first !== activeItem ? { href: first.href } : {}) }]
      : [];
    return [...space, { label: activeItem.label, ...(onPage ? {} : { href: activeItem.href }) }];
  }, [activeGroup, activeItem, pathname]);
  const navigationTrailEndsOnPage = navigationTrail.at(-1)?.href === undefined;
  // The facts of the document on screen, for the status bar: handed over the same way, through a channel that never changes.
  const pageStatusHost = usePageStatusHost();
  // A tool screen in « Plan seul » asks for the whole screen: the shell's parts step aside (data-page-alone).
  const pageAloneHost = usePageAloneHost();
  const page = (
    <PageTrailProvider value={pageTrailHost.publish}>
      <PageStatusProvider value={pageStatusHost.channel}>
        <PageAloneProvider value={pageAloneHost.channel}>{children}</PageAloneProvider>
      </PageStatusProvider>
    </PageTrailProvider>
  );
  const canCreateAffaire = (tenantRole === "admin" || tenantRole === "engineer") && !PAGES_OFFERING_NEW_AFFAIRE.has(pathname);
  const sidebarState = sidebarChoice ??
    (isToolWorkspace || isProductionWorkspace || isPlanViewerRoute(pathname) || hasOwnNavigationRoute(pathname) ? "closed" : "auto");
  const sidebarOpen = sidebarState === "open" || (sidebarState === "auto" && isWideViewport);

  // The space's pages in the compact menu, less those the page's own navigation already names.
  const spaceMenuGroups = (hiddenLabels: ReadonlySet<string>) => navGroups.map(group => (
    <div key={group.key} className={styles.menuGroup}>
      {group.items.length > 1 && group.items[0]?.label !== group.label && <p className="px-4 font-semibold">{group.label}</p>}
      {group.items.filter(item => !hiddenLabels.has(item.sourceLabel)).map(item => {
        const current = !hasPageNavigation && isDashboardNavPage(pathname, item.href, item.navId);
        return (
          <Link
            key={item.navId ?? item.href}
            href={item.href}
            prefetch={false}
            className={cn(buttonVariants({ variant: "ghost" }), styles.menuItem)}
            aria-current={current ? "page" : undefined}
            data-active={(!hasPageNavigation && item === activeItem) || undefined}
            title={item.title}
            onClick={() => closeMenu(current)}
          >
            {item.icon}
            <span>{item.href === "/dashboard/orders" ? group.label : item.label}</span>
          </Link>
        );
      })}
    </div>
  ));

  // The account: the header holds it under 64rem, the rail's foot from there. One of the two is shown at any width.
  const accountMenu = (side: "bottom" | "right") => (
    <Popover key={pathname}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon" />}
        className={cn(styles.action, styles.account)}
        aria-label={uiText("Compte de {name}, {initials}").replace(/\{(name|initials)\}/g,
          (_, key: string) => key === "name" ? displayName : userInitials)}
        data-active={pathname === "/dashboard/profile" || undefined}
      >
        <span className={styles.accountMark} aria-hidden="true">{userInitials}</span>
      </PopoverTrigger>
      <PopoverContent side={side} align="end" className="w-[min(18rem,calc(100vw-1rem))]">
        <PopoverTitle className="wrap-anywhere">{displayName}</PopoverTitle>
        {tenantName && <p className="wrap-anywhere text-muted-foreground">{tenantName}</p>}
        {isSidebarFlagIndicatorEnabled && <p className="text-muted-foreground">Fonctionnalités actives</p>}
        <Link
          href="/dashboard/profile"
          prefetch={false}
          aria-current={pathname === "/dashboard/profile" ? "page" : undefined}
          className={cn(buttonVariants({ variant: "outline" }), styles.menuItem)}
        >
          Mon profil
        </Link>
        <Button variant="outline" role="switch" aria-checked={isExpert} className={styles.menuItem}
          aria-label={isExpert ? "Mode Expert actif, basculer en Simplifié" : "Mode Simplifié actif, basculer en Expert"}
          onClick={() => setMode(isExpert ? "simplified" : "expert")}>
          {isExpert ? "Mode Expert" : "Mode Simplifié"}
        </Button>
        <LanguagePicker />
      </PopoverContent>
    </Popover>
  );

  return (
    <PageNavigationProvider value={pageNavigationHost.publish}>
      <div
        className={cn("bg-background", styles.root)}
        ref={shellRef}
        data-app-shell
        data-sidebar={hasSidebar ? sidebarState : "closed"}
        data-page-navigation={hasPageNavigation ? "" : undefined}
        data-tool-workspace={isToolWorkspace || undefined}
        data-production-workspace={isProductionWorkspace || undefined}
        data-page-alone={pageAloneHost.alone || undefined}
        data-navigation-mode="workspace"
      >
        <a
          href="#dashboard-main-content"
          className="sr-only fixed! left-3 top-3 z-(--z-dialog) rounded-control bg-surface px-4 py-4 font-semibold text-primary shadow-lg focus:not-sr-only focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-primary"
        >
          Aller au contenu principal
        </a>

        <header ref={headerRef} aria-label="MergeOne" className={cn("no-print", styles.header)} data-dashboard-header>
          <Link href="/dashboard" prefetch={false} className={styles.brand}>
            <span className={styles.brandName}>MergeOne</span>
            <span className="sr-only"> — Accueil</span>
          </Link>
          {hasSidebar ? (
            <IconButton
              label={sidebarOpen ? "Masquer les pages" : "Afficher les pages"}
              icon={sidebarOpen ? <PanelLeftCloseIcon strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftOpenIcon strokeWidth={1.75} aria-hidden="true" />}
              className={cn(styles.action, styles.sidebarToggle)}
              aria-expanded={sidebarOpen}
              aria-controls={APP_SIDEBAR_ID}
              onClick={() => setSidebarChoice(sidebarOpen ? "closed" : "open")}
              tooltipSide="bottom"
            />
          ) : null}
          {pageTrailHost.trail
            ? <AppTrail items={pageTrailHost.trail} />
            : <AppTrail items={navigationTrail} currentIsLast={navigationTrailEndsOnPage} />}
          {navGroups.length > 0 && (
            <Popover
              open={compactMenuOpen}
              onOpenChange={(open, { reason }) => {
                restoreFocusOnCloseRef.current = reason === "escape-key" || reason === "trigger-press";
                setCompactMenuOpen(open);
              }}
            >
              <PopoverTrigger
                ref={menuButtonRef}
                render={<Button variant="ghost" />}
                className={styles.compactMenu}
                aria-label="Ouvrir le menu principal"
              >
                <span>Menu</span>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                id="dashboard-compact-menu"
                initialFocus={menuCloseButtonRef}
                finalFocus={() => restoreFocusOnCloseRef.current ? menuButtonRef.current : false}
                className="w-[min(22rem,calc(100vw-1rem))] max-h-(--available-height) gap-1 overflow-hidden border border-border"
              >
                <div className="flex items-center justify-between gap-2">
                  <PopoverTitle className="text-base font-semibold">Navigation principale</PopoverTitle>
                  <Button ref={menuCloseButtonRef} variant="ghost" className="min-h-11" onClick={() => closeMenu(true)}>
                    Fermer le menu
                  </Button>
                </div>
                <nav className="min-h-0 overflow-y-auto" aria-label="Menu principal">
                  {/* The page's sections come first: under 64rem the sidebar is folded into this menu. A space page
                      named like one of them gives way, and the page's item is then the only one marked. */}
                  {hasPageNavigation ? addressNavigation(navigation => (
                    <>
                      <PageNavigationMenuGroup navigation={navigation} onClose={closeMenu} onSwitched={focusSwitchedSection} />
                      {spaceMenuGroups(new Set(navigation.items.map(item => item.sourceLabel ?? item.label)))}
                    </>
                  )) : spaceMenuGroups(new Set())}
                </nav>
              </PopoverContent>
            </Popover>
          )}

          <div className={styles.actions}>
            {canCreateAffaire ? (
              <Link href={NEW_AFFAIRE_HREF} prefetch={false} className={cn(buttonVariants({ variant: "ghost" }), styles.action, styles.headerLink)}>
                <PlusIcon strokeWidth={1.75} aria-hidden="true" />
                <span>Nouvelle affaire</span>
              </Link>
            ) : null}
            <Tooltip type="label">
              <TooltipTrigger
                render={<Button variant="ghost" />}
                className={cn(styles.action, styles.search)}
                aria-keyshortcuts="Control+K Meta+K"
                data-shortcut={isApplePlatform ? "⌘K" : "Ctrl K"}
                onClick={openCommandPalette}
              >
                <SearchIcon strokeWidth={1.75} aria-hidden="true" />
                <span className={styles.searchLabel}>Recherche rapide</span>
              </TooltipTrigger>
              <TooltipContent side="bottom" className={styles.searchTooltip}>Recherche rapide</TooltipContent>
            </Tooltip>
            {profile && tenantId && tenantRole ? (
              <DeferredAnalysisProgress key={`${tenantId}:${profile.id}`} tenantId={tenantId} userId={profile.id} active={pathname === "/dashboard/notifications"} />
            ) : null}
            {assistant && <div ref={assistant.setHeaderTarget} className="contents empty:hidden" />}
            <span className={styles.headerAccount}>
              {accountMenu("bottom")}
              <SignOutButton className={styles.action} />
            </span>
          </div>
        </header>

        {/* The rail, from 64rem, the account at its foot; under it the spaces are in the header's « Menu ». */}
        <WorkspaceGlobalNavigation
          groups={navGroups}
          pathname={pathname}
          activeKey={activeGroup?.key ?? null}
          foot={<>{accountMenu("right")}<SignOutButton className={styles.action} tooltipSide="right" /></>}
        />

        {hasPageNavigation ? addressNavigation(navigation => (
          <AppSidebar navigation={navigation} tenantName={tenantName} />
        )) : sidebarGroup ? (
          <AppSidebar navigation={spaceNavigation(sidebarGroup, pathname)} tenantName={tenantName} />
        ) : null}

        <div className={styles.column}>
          <main
            ref={mainContentRef}
            id="dashboard-main-content"
            tabIndex={-1}
            data-density={density}
            className="min-w-0 min-h-0 flex-1 focus:outline-none"
          >
            {isToolWorkspace ? (
              // Tool mode: the screen owns the whole height between the shell bars; its panels scroll, never the page.
              <div className={styles.tool} data-layout="tool">
                {page}
              </div>
            ) : (
              <div hidden={showWorkbook}
                className={cn(styles.content, "mx-auto w-full px-page pb-6 sm:pb-8",
                  isProductionWorkspace ? "dashboard-workspace-content pt-0" : "py-6 sm:py-8")}
              >
                {page}
              </div>
            )}
            {hasAssistant && (showWorkbook || workbookVisited) ? (
              <div hidden={!showWorkbook} className="mx-auto w-full px-page py-6 sm:py-8">
                {/* Kept mounted once visited: it hands over its trail only while it is the page on screen. */}
                <PageTrailProvider value={showWorkbook ? pageTrailHost.publish : null}>
                  <WorkbookImportWorkspace visible={showWorkbook} />
                </PageTrailProvider>
              </div>
            ) : null}
          </main>
        </div>
        {/* After the column, not in it: the column is a size container, and from 64rem the bar is held to the screen. */}
        <AppStatusBar agentScope={tenantId && profile ? tenantId + "/" + profile.id : null} tenantName={tenantName} appVersion={appVersion} appBuildId={appBuildId} onShowShortcuts={openShortcuts}
          status={pageStatusHost.status} />

        {shortcutsOpen ? (
          <KeyboardShortcutsModal
            open={shortcutsOpen}
            onOpenChange={changeShortcutsOpen}
            activeContext={shortcutContext}
          />
        ) : null}
      </div>
    </PageNavigationProvider>
  );
}
