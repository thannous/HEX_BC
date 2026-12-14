"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";

import {
  subscribe as subscribeCockpit,
  getSnapshot as getCockpitSnapshot,
  getServerSnapshot as getCockpitServerSnapshot,
} from "@/lib/stores/cockpit-suggestions-store";

import { getAssistantOpener, subscribeAssistantOpener } from "@/lib/assistant/assistant-opener";
import { normalizeAffaireSearch } from "@/lib/affaires/list-search";
import { allows } from "@/lib/auth/role-policy";
import { useUserContext } from "@/lib/auth/user-context";
import { UUID_PATTERN } from "@/lib/value-guards";
import { useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { useUiMode } from "@/hooks/useUiMode";
import { dispatchCockpitExecuteAction } from "@/lib/cockpit/events";
import {
  buildNavGroups,
  type BuildNavGroupsInput,
  type NavGroup as SidebarNavGroup,
} from "@/lib/navigation/build-nav-groups";

export type CommandItem = {
  id: string;
  group: "recent" | "actions" | "navigation";
  label: string;
  description?: string;
  keywords?: string[];
  href?: string;
  action?: () => void;
};

export type CommandGroup = {
  key: CommandItem["group"];
  label: string;
  items: CommandItem[];
};

const NAVIGATION_KEYWORDS_BY_HREF: Readonly<Record<string, string[]>> = {
  "/dashboard/affaires": ["affaire", "project", "projet", "chiffrage", "devis"],
  "/dashboard/planning": ["heures", "planning", "personnel", "régie", "équipes"],
  "/dashboard/finance": ["finance", "trésorerie", "facturation", "factures", "retenues", "rentabilité"],
  "/dashboard/orders": ["order", "commande", "bon"],
  "/dashboard/admin": ["admin", "parametres", "settings", "tenant"],
  "/dashboard/analytics": ["analytics", "tableau", "bord", "dashboard", "kpi", "statistiques"],
  "/dashboard/profile": ["profile", "profil", "compte"],
};

const NAVIGATION_KEYWORDS_BY_NAVID: Readonly<Record<string, string[]>> = {
  takeoff: ["takeoff", "metre", "plan", "extraction"],
  referentiel: ["referentiel", "produit", "catalogue", "ouvrage", "fournisseur", "chantier"],
  tarifs: ["tarif", "prix", "price", "indice"],
};

const PROFILE_NAV_ITEM: CommandItem = {
  id: "nav-profile",
  group: "navigation",
  label: "Mon profil",
  keywords: NAVIGATION_KEYWORDS_BY_HREF["/dashboard/profile"],
  href: "/dashboard/profile",
};

const ACTION_ITEMS: CommandItem[] = [
  {
    id: "action-new-order",
    group: "actions",
    label: "Nouveau bon de commande",
    keywords: ["creer", "nouveau", "commande", "order"],
    href: "/dashboard/orders/new",
  },
  {
    id: "action-new-estimate",
    group: "actions",
    label: "Nouveau chiffrage",
    keywords: ["creer", "nouveau", "chiffrage", "estimate", "devis"],
    href: "/dashboard/estimates/new",
  },
];

function toNavigationItemId(href: string) {
  const normalized = href.replace(/^\/+/, "").replace(/[^a-zA-Z0-9]+/g, "-");
  return `nav-${normalized}`;
}

export function buildNavigationItemsFromNavGroups(
  navGroups: SidebarNavGroup[]
): CommandItem[] {
  const navigationItems: CommandItem[] = navGroups.flatMap((group) =>
    group.items.map((item) => {
      const keywords = item.navId
        ? NAVIGATION_KEYWORDS_BY_NAVID[item.navId]
        : NAVIGATION_KEYWORDS_BY_HREF[item.href];
      return {
        id: toNavigationItemId(item.navId ?? item.href),
        group: "navigation" as const,
        label: item.label,
        keywords: keywords ?? [],
        href: item.href,
      };
    })
  );

  navigationItems.push(PROFILE_NAV_ITEM);

  return navigationItems;
}

export function buildNavigationItems(input: BuildNavGroupsInput): CommandItem[] {
  return buildNavigationItemsFromNavGroups(buildNavGroups(input));
}

export function assignmentCommands(pathname: string, role: BuildNavGroupsInput["role"], canAssign = role === "admin"): CommandItem[] {
  const id = /^\/dashboard\/affaires\/([^/]+)/.exec(pathname)?.[1];
  const current = Boolean(id && UUID_PATTERN.test(id));
  const items: CommandItem[] = [];
  if (canAssign) items.push({
    id: "action-assign-affaire", group: "actions", label: "Affecter le chiffrage",
    description: current ? "Responsable de cette affaire" : "Affaires · Plus d’actions sur la ligne de l’affaire",
    keywords: ["assigner", "équipe", "equipe", "confier", "responsable"],
    href: current ? `/dashboard/affaires/${id}#affectation` : "/dashboard/affaires",
  });
  if (role === "admin") items.push({
    id: "action-manage-members", group: "actions", label: "Gérer les membres de l’organisation",
    keywords: ["ajouter", "équipe", "equipe", "utilisateur"], href: "/dashboard/memberships",
  });
  return items;
}

const RECENTS_KEY = "command-palette-recents";
const AFFAIRE_SEARCH_ID = "nav-search-affaires";
const AFFAIRES_PATH = "/dashboard/affaires";
const MAX_RECENTS = 5;

export function fuzzyMatch(query: string, item: CommandItem): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const target = [item.label, item.description ?? "", ...(item.keywords ?? [])]
    .join(" ")
    .toLowerCase();
  return terms.every((term) => target.includes(term));
}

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

export function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
    return true;
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase());
  }
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(
    target.closest(
      "[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']"
    )
  );
}

function loadRecents(allItems: CommandItem[]): CommandItem[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const ids: string[] = JSON.parse(raw);
    return ids
      .map((id) => allItems.find((item) => item.id === id))
      .filter((item): item is CommandItem => item != null)
      .map((item) => ({ ...item, group: "recent" as const }));
  } catch {
    return [];
  }
}

function saveRecent(id: string) {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    const ids: string[] = raw ? JSON.parse(raw) : [];
    const next = [id, ...ids.filter((i) => i !== id)].slice(0, MAX_RECENTS);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function useCommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const { profile } = useUserContext();
  const { isExpert } = useUiMode();
  const { status: takeoffStatus, enabled: isTakeoffEnabled } = useTakeoffEnabled();
  const tenantRole = profile?.tenant_role ?? null;
  const canAssign = allows(profile, "assign");

  const navigationItems = useMemo(
    () =>
      buildNavigationItems({
        pathname,
        role: tenantRole,
        uiMode: isExpert ? "expert" : "simplified",
        featureFlags: {
          takeoffEnabled: takeoffStatus === "ready" && isTakeoffEnabled,
        },
      }),
    [pathname, tenantRole, isExpert, takeoffStatus, isTakeoffEnabled]
  );
  const canSearchAffaires = navigationItems.some((item) => item.href === AFFAIRES_PATH);
  const cockpitSuggestions = useSyncExternalStore(
    subscribeCockpit,
    getCockpitSnapshot,
    getCockpitServerSnapshot
  );

  // Present while the assistant's chatbox can open on this page: the same function as its button and Ctrl+J.
  const openAssistant = useSyncExternalStore(subscribeAssistantOpener, getAssistantOpener, () => null);

  const allItems = useMemo(() => {
    const assistantActions: CommandItem[] = openAssistant ? [{
      id: "action-open-assistant",
      group: "actions",
      label: "Ouvrir l’assistant",
      description: "Ctrl J · ⌘ J sur Mac",
      keywords: ["assistant", "ia", "question", "chat", "aide"],
      action: openAssistant,
    }] : [];
    const contextualActions: CommandItem[] = cockpitSuggestions.suggestions.map((s) => ({
      id: `cockpit-${s.actionId}`,
      group: "actions" as const,
      label: s.label,
      description: s.preview,
      keywords: ["cockpit", s.intent.replace(/_/g, " ")],
      ...(s.target.kind === "navigate"
        ? {
            action: () =>
              dispatchCockpitExecuteAction({
                projectId: cockpitSuggestions.projectId,
                suggestion: s,
              }),
          }
        : {
            action: () =>
              dispatchCockpitExecuteAction({
                projectId: cockpitSuggestions.projectId,
                suggestion: s,
              }),
          }),
    }));
    return [...ACTION_ITEMS, ...assignmentCommands(pathname, tenantRole, canAssign), ...assistantActions, ...contextualActions, ...navigationItems];
  }, [navigationItems, cockpitSuggestions, openAssistant, pathname, tenantRole, canAssign]);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [recents, setRecents] = useState<CommandItem[]>([]);

  const openPalette = useCallback(() => {
    setRecents(loadRecents(allItems));
    setQuery("");
    setSelectedIndex(0);
    setOpen(true);
  }, [allItems]);

  const closePalette = useCallback(() => {
    setOpen(false);
  }, []);

  const groups: CommandGroup[] = useMemo(() => {
    const filtered = query
      ? allItems.filter((item) => fuzzyMatch(query, item))
      : allItems;

    const result: CommandGroup[] = [];

    if (!query && recents.length > 0) {
      result.push({ key: "recent", label: "Récents", items: recents });
    }

    const actions = filtered.filter((i) => i.group === "actions");
    if (actions.length > 0) {
      result.push({ key: "actions", label: "Actions", items: actions });
    }

    const navigation = filtered.filter((i) => i.group === "navigation");
    // Keep existing shortcuts first. Only the list page reads matching projects, after selection.
    const term = canSearchAffaires ? normalizeAffaireSearch(query) : null;
    if (term) {
      navigation.push({
        id: AFFAIRE_SEARCH_ID,
        group: "navigation",
        label: `Rechercher « ${term} » dans les affaires`,
        action: () => {
          // From the list, keep the same filters as a search typed into its own field.
          const params = new URLSearchParams(pathname === AFFAIRES_PATH ? window.location.search : "");
          if (params.get("q") !== term) params.delete("cursor");
          params.set("q", term);
          router.push(`${AFFAIRES_PATH}?${params}`);
        },
      });
    }
    if (navigation.length > 0) {
      result.push({
        key: "navigation",
        label: "Navigation",
        items: navigation,
      });
    }

    return result;
  }, [query, recents, allItems, canSearchAffaires, pathname, router]);

  const flatItems = useMemo(
    () => groups.flatMap((g) => g.items),
    [groups]
  );

  const clampedSelectedIndex =
    flatItems.length === 0 ? 0 : Math.min(selectedIndex, flatItems.length - 1);

  const execute = useCallback(
    (item: CommandItem) => {
      closePalette();
      if (item.id !== AFFAIRE_SEARCH_ID) saveRecent(item.id);

      if (item.action) {
        item.action();
      } else if (item.href) {
        // A same-page router push does not fire hashchange. Use the existing
        // trigger when the hub is already here, otherwise follow its deep link.
        if (item.id === "action-assign-affaire") {
          const trigger = document.querySelector<HTMLButtonElement>("button#affectation");
          if (trigger && !trigger.closest("[hidden]")) {
            if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
            return;
          }
        }
        router.push(item.href);
      }
    },
    [router, closePalette]
  );

  const selectedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        if (!open && isTextEditingTarget(e.target)) return;
        e.preventDefault();
        if (open) {
          closePalette();
        } else {
          openPalette();
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, openPalette, closePalette]);

  const handlePaletteKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          flatItems.length === 0 ? 0 : (prev + 1) % flatItems.length
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          flatItems.length === 0
            ? 0
            : (prev - 1 + flatItems.length) % flatItems.length
        );
      } else if (e.key === "Enter") {
        e.preventDefault();
        const item = flatItems[clampedSelectedIndex];
        if (item) execute(item);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closePalette();
      }
    },
    [flatItems, clampedSelectedIndex, execute, closePalette]
  );

  return {
    open,
    canSearchAffaires,
    setOpen: closePalette,
    query,
    setQuery,
    selectedIndex: clampedSelectedIndex,
    setSelectedIndex,
    groups,
    flatItems,
    execute,
    handlePaletteKeyDown,
    selectedRef,
    pathname,
  };
}
