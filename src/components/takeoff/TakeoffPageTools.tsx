"use client";

import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";

import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import { itemTableLineDetailHref, itemTableReturnHref, ITEM_TABLE_PARAM_PREFIX } from "@/lib/takeoff/item-detail-address";
import { chooseItemDetailPlan } from "@/lib/takeoff/item-detail";
import { fetchItemLine, fetchItemTable } from "@/lib/takeoff/item-table-client";
import { itemTableSectionTitleSchema, type ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { itemTableAddressParams, readItemTableAddress, withItemTableParams } from "@/lib/takeoff/item-table-query";
import { UUID_PATTERN } from "@/lib/value-guards";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import { useDashboardAssistant } from "@/components/assistant/dock-context";

import {
  createTakeoffToolViewStore, TakeoffToolViewContext, TAKEOFF_TOOL_NOT_FOUND, TAKEOFF_TOOL_TABLE_FAILURE, type TakeoffToolRow,
} from "./takeoff-tool-view";
import { createTakeoffReviewController, takeoffReviewWebMcpTools } from "./takeoff-review-controller";

const SECTION_INPUT = z.strictObject({ section: z.string().trim().pipe(itemTableSectionTitleSchema).optional() });
const POSTE_INPUT = z.strictObject({ poste: z.string().regex(UUID_PATTERN) });
const ANNOTATIONS = { untrustedContentHint: true } as const;
const OUTPUT_LIMIT = 1_500;
const VIEW_TIMEOUT = 15_000;
const CANCELLED = { erreur: "La consultation a été interrompue." };
const OUTSIDE_AFFAIRE = { erreur: "Ouvrez le métré de cette affaire pour utiliser cet outil." };
const MISSING_REFERENCE = { erreur: "Cette affaire ne contient aucune référence DPGF." };
const TOO_LARGE = { erreur: "Précisez une section." };

const cut = (value: string, length: number) => Array.from(value).slice(0, length).join("");
const fits = (value: object) => JSON.stringify(value).length <= OUTPUT_LIMIT;
const queryOf = (url: URL) => url.searchParams.toString();
const normalizeSection = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "")
  .toLocaleLowerCase("fr").replaceAll("œ", "oe").replaceAll("æ", "ae");

function sectionRefusal(titles: string[], ambiguous: boolean) {
  if (!titles.length) return { erreur: "Section inconnue. Cette affaire n’a aucune section." };
  const prefix = (ambiguous ? "Plusieurs sections correspondent." : "Section inconnue.") + " Sections de l’affaire : ";
  const listed: string[] = [];
  for (const title of titles) {
    if (!fits({ erreur: prefix + [...listed, title].join(", ") + "…" })) break;
    listed.push(title);
  }
  return { erreur: prefix + listed.join(", ") + (listed.length < titles.length ? "…" : ".") };
}

function lineFacts(line: ItemTableResponseLine) {
  return {
    poste: line.itemId,
    libelle: cut(line.label, 60),
    unite: line.expectedUnit === null ? null : cut(line.expectedUnit, 32),
    dpgf: line.reference?.quantity ?? null,
    mesure: line.observed?.quantity ?? null,
    retenu: line.retained?.quantity ?? null,
    ecart: line.gap?.quantity ?? null,
    ecartPct: line.gap?.percent ?? null,
  };
}

function reviewError(error: unknown) {
  if (isTakeoffApiError(error) && error.status === 422 && error.code === "TAKEOFF_ITEM_SELECTION_TOO_LARGE") return TOO_LARGE;
  return { erreur: TAKEOFF_TOOL_TABLE_FAILURE };
}

function reviewResult(section: string | null, page: { total: number; lines: TakeoffToolRow[] }) {
  const lignes = page.lines.slice(0, 8).map((row) => {
    if (!("line" in row)) return {
      poste: row.itemId, libelle: cut(row.label, 60), unite: null, dpgf: null, mesure: null,
      retenu: null, ecart: null, ecartPct: null, plan: null, etat: row.etat,
    };
    return {
      ...lineFacts(row.line),
      plan: chooseItemDetailPlan(row.line, { planKey: null, jobId: null, source: null, answerId: null, observationId: null }).kind !== "none",
    };
  });
  const result = { section: section === null ? null : cut(section, 120), total: page.total, lignes, autres: 0 };
  do {
    result.autres = page.lines.length - lignes.length;
    if (fits(result)) return result;
    lignes.pop();
  } while (lignes.length);
  result.autres = page.lines.length;
  return result;
}

type ToolNavigation = Pick<ReturnType<typeof useRouter>, "push" | "replace">;
type ViewStore = ReturnType<typeof createTakeoffToolViewStore>;

function makeTools(projectId: string, router: ToolNavigation, store: ViewStore): WebMcpTool[] {
  const pathname = `/dashboard/affaires/${projectId}/takeoff`;
  const current = () => new URL(window.location.href);
  const canUseTools = (url: URL) => url.pathname === pathname && !url.searchParams.has(EARLIER_ANALYSIS_PARAM);
  const showsQuery = (query: string) => {
    const url = current();
    return canUseTools(url) && queryOf(url) === query;
  };
  let active = false;
  function execute(run: (input: unknown, signal: AbortSignal, from: URL) => Promise<object>): WebMcpTool["execute"] {
    return async (input, { signal }) => {
      if (signal.aborted) return CANCELLED;
      if (active) return { erreur: "Une consultation du métré est déjà en cours." };
      active = true;
      try {
        const from = current();
        if (!canUseTools(from)) return OUTSIDE_AFFAIRE;
        const result = await run(input, signal, from);
        return fits(result) ? result : { erreur: "La réponse dépasse la taille autorisée." };
      } catch (error) {
        return signal.aborted ? CANCELLED : reviewError(error);
      } finally {
        active = false;
      }
    };
  }

  return [
    {
      name: "filtrer_ecarts_metre",
      description: "Filtre le tableau des postes de l’affaire ouverte sur les écarts entre quantité DPGF et quantité mesurée qui dépassent 1 % et restent à vérifier, puis renvoie les postes affichés. À utiliser pour les écarts de métré de toute l’affaire ou d’un lot. Change la vue sans modifier les données.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: { section: { type: "string", description: "Nom du lot ou de la section, par exemple « plomberie ». Omettre pour toute l’affaire." } },
      },
      annotations: ANNOTATIONS,
      execute: execute(async (input, signal, from) => {
        const parsed = SECTION_INPUT.safeParse(input);
        if (!parsed.success) return { erreur: "Indiquez un nom de section valide ou omettez la section." };
        const overview = await fetchItemTable(projectId, readItemTableAddress(new URLSearchParams()), false, { includeDpgfReference: true, signal });
        if (signal.aborted || current().href !== from.href) return CANCELLED;
        const titles = (overview.facets.sections ?? []).map(({ value }) => value);
        const requested = parsed.data.section;
        const candidates = requested === undefined ? [] : titles.filter((title) => normalizeSection(title) === normalizeSection(requested));
        const section = candidates.find((title) => title === requested) ?? (candidates.length === 1 ? candidates[0] : null);
        if (requested !== undefined && section === null) return sectionRefusal(titles, candidates.length > 1);
        if (overview.hasDpgfReference === false) return MISSING_REFERENCE;
        if (overview.hasDpgfReference !== true) return { erreur: TAKEOFF_TOOL_TABLE_FAILURE };

        // The requested lot (or whole affaire) is independent of previous plan, state and other filters.
        const tableQuery = queryOf(new URL(itemTableReturnHref(projectId, from.searchParams, null), from.origin));
        const query = withItemTableParams(tableQuery, itemTableAddressParams({
          scope: { kind: "affaire" }, filter: { gap: "review", sections: section === null ? undefined : [section] },
          offset: 0, focusItemId: null,
        }, ITEM_TABLE_PARAM_PREFIX)).toString();
        router.replace(`${pathname}?${query}`, { scroll: false });
        const shown = await store.wait(() => {
          const table = store.read().table;
          return table?.query === query && showsQuery(query) ? table : undefined;
        }, AbortSignal.any([signal, AbortSignal.timeout(VIEW_TIMEOUT)]));
        if (signal.aborted) return CANCELLED;
        if (!shown) return { erreur: "Le tableau des écarts ne s’est pas affiché à temps." };
        if ("error" in shown) return reviewError(shown.error);
        return reviewResult(section, shown.page);
      }),
    },
    {
      name: "ouvrir_preuve_ecart",
      description: "Ouvre le détail d’un poste de métré sur la page du plan où il a été mesuré et renvoie ses quantités DPGF, mesurée et retenue. À utiliser après filtrer_ecarts_metre, avec l’identifiant poste d’une ligne. Change la vue sans modifier les données.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["poste"],
        properties: { poste: { type: "string", description: "Identifiant du poste renvoyé par filtrer_ecarts_metre." } },
      },
      annotations: ANNOTATIONS,
      execute: execute(async (input, signal, from) => {
        const parsed = POSTE_INPUT.safeParse(input);
        if (!parsed.success) return { erreur: "L’identifiant du poste est invalide." };
        const itemId = parsed.data.poste.toLowerCase();
        const item = await fetchItemLine(projectId, itemId, false, { signal }).catch((error: unknown) => {
          if (isTakeoffApiError(error) && error.status === 404) return null;
          throw error;
        });
        if (signal.aborted || current().href !== from.href) return CANCELLED;
        if (!item || item.projectId !== projectId.toLowerCase() || item.line.itemId !== itemId) return { erreur: TAKEOFF_TOOL_NOT_FOUND };
        const href = itemTableLineDetailHref(projectId, item.line, from.searchParams);
        const query = queryOf(new URL(href, from.origin));
        router.push(href, { scroll: false });

        const readDetail = () => {
          const { detail, plan } = store.read();
          if (detail?.query !== query || !showsQuery(query) || ("line" in detail && detail.line.itemId !== itemId)) return;
          const currentPlan = "line" in detail && plan?.query === query && plan.identity === detail.planIdentity ? plan : undefined;
          return { detail, plan: currentPlan };
        };
        await store.wait(() => {
          const view = readDetail();
          if (!view) return;
          if ("error" in view.detail) return view;
          const { decision } = view.detail;
          if ((decision.shown || !decision.pending) && (view.plan?.painted || view.plan?.unavailable)) return view;
        }, AbortSignal.any([signal, AbortSignal.timeout(VIEW_TIMEOUT)]));
        if (signal.aborted) return CANCELLED;
        const shown = readDetail();
        if (!shown) return { erreur: "Le détail du poste ne s’est pas affiché à temps." };
        const { detail, plan } = shown;
        if ("error" in detail) return { erreur: detail.error };
        const line = detail.line;
        const reference = line.reference?.dpgfReference;
        const facts = {
          ...lineFacts(line),
          ...(reference && { refDpgf: cut(reference, 70) }),
          ...(!detail.decision.shown && {
            retenu: null, ecart: null, ecartPct: null, decisionIndisponible: detail.decision.message,
          }),
        };
        if (plan?.unavailable) return { ...facts, plan: null, planIndisponible: plan.unavailable };
        const name = plan?.name ?? detail.planName;
        return { ...facts, plan: { nom: name === null ? null : cut(name, 70), page: detail.planIdentity.page, affiche: plan?.painted ?? false } };
      }),
    },
  ];
}

function TakeoffToolRegistration({ projectId, enabled, store }: { projectId: string; enabled: boolean; store: ViewStore }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const review = useMemo(() => createTakeoffReviewController(projectId, router, store), [projectId, router, store]);
  const tools = useMemo(() => [...makeTools(projectId, router, store), ...takeoffReviewWebMcpTools(review)], [projectId, router, store, review]);
  const onPage = pathname === review.pathname && !params.has(EARLIER_ANALYSIS_PARAM);
  useWebMcpTools(enabled && onPage, tools);
  // The assistant's card and its written and spoken tools follow the same page (no assistant: no dock, nothing declared).
  const registerReview = useDashboardAssistant()?.registerTakeoffReview;
  useEffect(() => {
    if (registerReview && onPage) return registerReview({ pathname: review.pathname, controller: review });
  }, [registerReview, onPage, review]);
  return null;
}

/**
 * The takeoff page's views (takeoff-tool-view), its WebMCP tools (`enabled`, MERGEONE_WEBMCP) and the assistant's guided
 * review of the gaps, which reads the same views.
 */
export function TakeoffPageTools({ projectId, enabled, children }: { projectId: string; enabled: boolean; children: ReactNode }) {
  const [store] = useState(createTakeoffToolViewStore);
  return (
    <TakeoffToolViewContext.Provider value={store}>
      <Suspense fallback={null}>
        <TakeoffToolRegistration projectId={projectId} enabled={enabled} store={store} />
      </Suspense>
      {children}
    </TakeoffToolViewContext.Provider>
  );
}
