"use client";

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
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { useUiMode } from "@/hooks/useUiMode";
import { buildNavGroups } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavItemActive, isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { isProductionWorkspaceRoute, isToolWorkspaceRoute } from "@/lib/navigation/dashboard-navigation-mode";
import { cn } from "@/lib/utils";
import { KeyboardIcon } from "lucide-react";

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
        items: group.items.filter(item => item.href !== "/dashboard/notifications"),
      })),
    [pathname, tenantRole, isExpert, takeoffStatus, isTakeoffEnabled]
  );


  return (
    <div
      className={cn("flex min-h-screen flex-col bg-background", styles.root)}
      data-tool-workspace={isToolWorkspace || undefined}
      data-production-workspace={isProductionWorkspace || undefined}
      data-navigation-mode="workspace"
    >
      <a
        href="#dashboard-main-content"
        className="sr-only fixed! left-3 top-3 z-(--z-dialog) rounded-control bg-surface px-4 py-4 font-semibold text-primary shadow-lg focus:not-sr-only focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-primary"
      >
        Aller au contenu principal
      </a>

      <header aria-label="MergeOne" className={cn("no-print", styles.header)} data-dashboard-header>
        <Link href="/dashboard" prefetch={false} className={styles.brand}>
          MergeOne<span className="sr-only"> — Accueil</span>
        </Link>
        <WorkspaceGlobalNavigation groups={navGroups} pathname={pathname} />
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
                {navGroups.map(group => (
                  <div key={group.key} className={styles.menuGroup}>
                    {group.items.length > 1 && group.items[0]?.label !== group.label && <p className="px-4 font-semibold">{group.label}</p>}
                    {group.items.map(item => {
                      const current = isDashboardNavPage(pathname, item.href, item.navId);
                      return (
                        <Link
                          key={item.navId ?? item.href}
                          href={item.href}
                          prefetch={false}
                          className={cn(buttonVariants({ variant: "ghost" }), styles.menuItem)}
                          aria-current={current ? "page" : undefined}
                          data-active={isDashboardNavItemActive(pathname, item.href, item.navId) || undefined}
                          title={item.title}
                          onClick={() => closeMenu(current)}
                        >
                          {item.icon}
                          <span>{item.href === "/dashboard/orders" ? group.label : item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                ))}
              </nav>
            </PopoverContent>
          </Popover>
        )}

        <div className={styles.actions}>
          {assistant && <div ref={assistant.setHeaderTarget} className="empty:hidden" />}
          {profile && tenantId && tenantRole ? (
            <DeferredAnalysisProgress key={`${tenantId}:${profile.id}`} tenantId={tenantId} userId={profile.id} active={pathname === "/dashboard/notifications"} />
          ) : null}
          <IconButton
            label="Afficher les raccourcis clavier"
            icon={<KeyboardIcon strokeWidth={1.75} aria-hidden="true" />}
            className={styles.action}
            onClick={openShortcuts}
            tooltipSide="bottom"
          />
          <Popover key={pathname}>
            <PopoverTrigger
              render={<Button variant="ghost" size="icon" />}
              className={cn(styles.action, styles.account)}
              aria-label={`Compte de ${displayName}, ${userInitials}`}
              data-active={pathname === "/dashboard/profile" || undefined}
            >
              {userInitials}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(18rem,calc(100vw-1rem))]">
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
            </PopoverContent>
          </Popover>
          <SignOutButton className={styles.action} />
        </div>
      </header>

      <main
        ref={mainContentRef}
        id="dashboard-main-content"
        tabIndex={-1}
        data-density={density}
        className="min-w-0 min-h-0 flex-1 pb-[var(--assistant-dock-reserve,0px)] focus:outline-none"
      >
        {isToolWorkspace ? (
          // Tool mode: the screen owns the whole height under the top bar; its panels scroll, never the page.
          <div className="h-[calc(100dvh-60px-var(--assistant-dock-reserve,0px))] overflow-hidden" data-layout="tool">
            {children}
          </div>
        ) : (
          <div hidden={showWorkbook}
              className={`${styles.content} mx-auto w-full px-4 pb-6 sm:px-6 sm:pb-8 ${
                isProductionWorkspace
                  ? "dashboard-workspace-content pt-0"
                  : "py-6 sm:py-8"
              }`}
            >
            {children}
          </div>
        )}
        {hasAssistant && (showWorkbook || workbookVisited) ? (
          <div hidden={!showWorkbook} className="mx-auto w-full px-4 py-6 sm:px-6 sm:py-8">
            <WorkbookImportWorkspace visible={showWorkbook} />
          </div>
        ) : null}
        {!isToolWorkspace ? (
            <footer className={cn("no-print mx-auto w-full px-4 pb-4 text-right text-micro font-medium tracking-wide text-subtle-foreground sm:px-6", styles.footer)}>
              <p
                role="note"
                aria-label={`Version de l'application ${appVersion}${
                  appBuildId ? `, build ${appBuildId}` : ""
                }`}
              >
                {`v${appVersion}${appBuildId ? ` · ${appBuildId}` : ""}`}
              </p>
            </footer>
        ) : null}
      </main>

      {shortcutsOpen ? (
        <KeyboardShortcutsModal
          open={shortcutsOpen}
          onOpenChange={changeShortcutsOpen}
          activeContext={shortcutContext}
        />
      ) : null}
    </div>
  );
}
