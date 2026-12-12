"use client";

import { TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";

import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { takeoffToolResults } from "@/lib/takeoff/atelier-tool-results";
import type { ItemTemplatePreviewTarget } from "@/lib/assistant/item-template-contract";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import { itemTableLineDetailHref, itemTableReturnHref, ITEM_TABLE_PARAM_PREFIX } from "@/lib/takeoff/item-detail-address";
import { chooseItemDetailPlan } from "@/lib/takeoff/item-detail";
import { fetchItemLine, fetchItemTable } from "@/lib/takeoff/item-table-client";
import { itemTableSectionTitleSchema, type ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { itemTableAddressParams, readItemTableAddress, withItemTableParams } from "@/lib/takeoff/item-table-query";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { UUID_PATTERN } from "@/lib/value-guards";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import {
  atelierWaitSignal, createTakeoffToolViewStore, sameAtelierScope, TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext,
  TAKEOFF_TOOL_NOT_FOUND, TAKEOFF_TOOL_TABLE_FAILURE,
  waitForAtelierPlan, type TakeoffToolRow,
} from "./takeoff-tool-view";
import { createTakeoffReviewController, offeredDecisions, takeoffReviewWebMcpTools } from "./takeoff-review-controller";
import { createItemTemplatePreviewController, itemTemplatePreviewWebMcpTool, itemTemplateReadWebMcpTools } from "./item-template-webmcp";
import { ATELIER_REVIEW_PARAM, ATELIER_REVIEW_VALUE, atelierProofs } from "./atelier-review-navigation";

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
const inAtelier = (params: Pick<URLSearchParams, "get">) =>
  params.get(ATELIER_REVIEW_PARAM) === ATELIER_REVIEW_VALUE && params.get(TAKEOFF_ANALYSIS_POINT_PARAM) === null;
const ATELIER_REFUSAL = { erreur: "La navigation assistée est indisponible dans cette revue." };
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
    // The poste's vertical part counted in « retenu » and its gap (lot 2c), said only where it counts: « mesure » is the
    // plans' alone, so the difference is explained, not guessed.
    ...(line.verticalPart?.status === "counted" ? { dontLiaisonsVerticales: line.verticalPart.quantity } : {}),
  };
}

function reviewError(error: unknown) {
  if (isTakeoffApiError(error) && error.status === 422 && error.code === "TAKEOFF_ITEM_SELECTION_TOO_LARGE") return TOO_LARGE;
  return { erreur: TAKEOFF_TOOL_TABLE_FAILURE };
}

function reviewResult(section: string | null, page: { total: number; lines: TakeoffToolRow[] }, reference?: (line: ItemTableResponseLine) => string) {
  const lignes = page.lines.slice(0, 8).map((row) => {
    if (!("line" in row)) return {
      poste: row.itemId, libelle: cut(row.label, 60), unite: null, dpgf: null, mesure: null,
      retenu: null, ecart: null, ecartPct: null, plan: null, etat: row.etat,
    };
    return {
      ...lineFacts(row.line),
      ...(reference && { poste: reference(row.line) }),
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
type AtelierMode = "native" | "sdk" | undefined;

function makeTools(projectId: string, router: ToolNavigation, store: ViewStore, atelierMode: AtelierMode, scoped: boolean, scope: AbortSignal | null): WebMcpTool[] {
  const sdkPilot = atelierMode === "sdk";
  const pathname = `/dashboard/affaires/${projectId}/takeoff`;
  const current = () => new URL(window.location.href);
  const canUseTools = (url: URL) => url.pathname === pathname && !url.searchParams.has(EARLIER_ANALYSIS_PARAM);
  const showsQuery = (query: string) => {
    const url = current();
    return canUseTools(url) && queryOf(url) === query;
  };
  const atelier = () => {
    const view = store.read().atelier;
    if (view?.current() && view.lifetime?.() === scope) return view;
  };
  function waitForAtelier(from: URL, signal: AbortSignal) {
    if (!scope || scope.aborted) return Promise.resolve(null);
    return store.wait(() => {
      if (current().href !== from.href) return null;
      const { atelier: view, atelierSdk: sdk } = store.read();
      if (!view?.current() || view.lifetime?.() !== scope) return;
      if (!sdkPilot) return { view, sdk: null };
      if (sdk?.navigation === view) return { view, sdk };
    }, AbortSignal.any([scope, signal, AbortSignal.timeout(VIEW_TIMEOUT)]));
  }
  let issuedFor: ReturnType<typeof atelier>;
  const issued = new Map<string, string>();
  let active = false;
  // Chrome 158 ignores the extra dictionary member. Both versions receive the same checked plain object.
  function tool(name: keyof typeof takeoffToolResults, run: (input: unknown, signal: AbortSignal, from: URL) => Promise<object>) {
    const schema = takeoffToolResults[name];
    const execute: WebMcpTool["execute"] = async (input, { signal }) => {
      if (signal.aborted) return CANCELLED;
      if (active) return { erreur: "Une consultation du métré est déjà en cours." };
      active = true;
      try {
        const from = current();
        if (!canUseTools(from) || (scoped && inAtelier(from.searchParams) !== Boolean(atelierMode))) return OUTSIDE_AFFAIRE;
        const result = await run(input, signal, from);
        return fits(result) ? schema.parse(result) : { erreur: "La réponse dépasse la taille autorisée." };
      } catch (error) {
        return signal.aborted ? CANCELLED : reviewError(error);
      } finally {
        active = false;
      }
    };
    return { name, outputSchema: z.toJSONSchema(schema), execute };
  }

  return [
    {
      description: atelierMode
        ? "Filtre les postes de l’affaire ouverte sur les écarts entre quantité DPGF et quantité à retenir (ce qu’une acceptation retiendrait) qui dépassent 1 % et restent à vérifier, puis renvoie les postes affichés. Dans la revue de l’affaire, omettre la section conserve le lot. Change la vue sans modifier les données."
        : "Filtre le tableau des postes de l’affaire ouverte sur les écarts entre quantité DPGF et quantité à retenir (ce qu’une acceptation retiendrait) qui dépassent 1 % et restent à vérifier, puis renvoie les postes affichés. À utiliser pour les écarts de métré de toute l’affaire ou d’un lot. Change la vue sans modifier les données.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: { section: { type: "string", description: "Nom du lot ou de la section, par exemple « plomberie ». Omettre pour toute l’affaire." } },
      },
      annotations: ANNOTATIONS,
      ...tool("filtrer_ecarts_metre", async (input, signal, from) => {
        const parsed = SECTION_INPUT.safeParse(input);
        if (!parsed.success) return { erreur: "Indiquez un nom de section valide ou omettez la section." };
        const workshop = atelierMode !== undefined && inAtelier(from.searchParams);
        const ready = workshop ? await waitForAtelier(from, signal) : undefined;
        if (workshop && !ready) return signal.aborted ? CANCELLED : ATELIER_REFUSAL;
        const overview = ready?.view.data ?? await fetchItemTable(projectId, readItemTableAddress(new URLSearchParams()), false, { includeDpgfReference: true, signal });
        if (signal.aborted || current().href !== from.href) return CANCELLED;
        const titles = (overview.facets.sections ?? []).map(({ value }) => value);
        const requested = parsed.data.section;
        const normalized = requested === undefined ? null : normalizeSection(requested);
        const candidates = normalized === null ? [] : titles.filter((title) => normalizeSection(title) === normalized);
        const section = candidates.find((title) => title === requested) ?? (candidates.length === 1 ? candidates[0] : null);
        if (requested !== undefined && section === null) return sectionRefusal(titles, candidates.length > 1);
        if (overview.hasDpgfReference === false) return MISSING_REFERENCE;
        if (overview.hasDpgfReference !== true) return { erreur: TAKEOFF_TOOL_TABLE_FAILURE };

        if (ready) {
          const { view, sdk } = ready;
          const lot = requested === undefined ? undefined : section;
          const query = sdk ? await sdk.filter(lot, signal) : view.filter(true, lot);
          if (!query) return ATELIER_REFUSAL;
          const shown = await store.wait(() => {
            const result = atelier();
            if (result?.query === query && sameAtelierScope(view, result) && result.data.filter.gap === "review") return result;
          }, atelierWaitSignal(view, signal));
          if (signal.aborted) return CANCELLED;
          issued.clear();
          issuedFor = shown;
          return shown ? reviewResult(section ?? shown.data.filter.sections?.[0] ?? null, {
            total: shown.data.page.total, lines: shown.data.page.lines.map(line => ({ line })),
          }, line => {
            const reference = crypto.randomUUID();
            issued.set(reference, line.itemId);
            return reference;
          }) : ATELIER_REFUSAL;
        }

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
      description: atelierMode
        ? "Ouvre la preuve d’un poste de métré sur la feuille où il a été mesuré et renvoie ses quantités DPGF, mesurée sur plan et retenue, et l’écart de la quantité à retenir à la DPGF. À utiliser après filtrer_ecarts_metre, avec l’identifiant poste d’une ligne. Dans la revue de l’affaire, ouvre la feuille dans l’Atelier. Change la vue sans modifier les données."
        : "Ouvre le détail d’un poste de métré sur la page du plan où il a été mesuré et renvoie ses quantités DPGF, mesurée sur plan et retenue, et l’écart de la quantité à retenir à la DPGF. À utiliser après filtrer_ecarts_metre, avec l’identifiant poste d’une ligne. Change la vue sans modifier les données.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["poste"],
        properties: { poste: { type: "string", description: "Identifiant du poste renvoyé par filtrer_ecarts_metre." } },
      },
      annotations: ANNOTATIONS,
      ...tool("ouvrir_preuve_ecart", async (input, signal, from) => {
        const parsed = POSTE_INPUT.safeParse(input);
        if (!parsed.success) return { erreur: "L’identifiant du poste est invalide." };
        const itemId = parsed.data.poste.toLowerCase();
        if (atelierMode !== undefined && inAtelier(from.searchParams)) {
          const ready = await waitForAtelier(from, signal);
          if (!ready) return signal.aborted ? CANCELLED : ATELIER_REFUSAL;
          const { view, sdk } = ready;
          const currentItem = view === issuedFor ? issued.get(itemId) : undefined;
          const line = view.data.page.lines.find(row => row.itemId === currentItem);
          if (!line) return { erreur: TAKEOFF_TOOL_NOT_FOUND };
          const proofs = atelierProofs(line);
          const proof = proofs.find(view.currentProof) ?? proofs[0];
          const visit = proof && (sdk ? await sdk.open(proof, signal) : view.open(proof, true));
          if (!proof || !visit) return { erreur: "Aucune preuve ne peut être ouverte pour ce poste dans cette revue." };
          const shown = await waitForAtelierPlan(store, view, visit, proof, signal);
          if (signal.aborted) return CANCELLED;
          if (!shown) return ATELIER_REFUSAL;
          return shown.unavailable
            ? { ...lineFacts(line), poste: itemId, plan: null, planIndisponible: shown.unavailable }
            : { ...lineFacts(line), poste: itemId, plan: { nom: shown.name ? cut(shown.name, 70) : null, page: proof.page, affiche: shown.painted } };
        }
        // A visible affaire row supplies only the poste id. Never pin a job from that snapshot:
        // the detail resolves the current reading and verifies its decision and PDF before we answer.
        const table = store.read().table;
        const visible = table?.query === queryOf(from) && "page" in table
          && readItemTableAddress(from.searchParams, ITEM_TABLE_PARAM_PREFIX).scope.kind === "affaire"
          && table.page.lines.some((row) => "line" in row && row.line.itemId === itemId);
        let href: string;
        if (visible) {
          href = takeoffItemDetailHref({ projectId, itemId, from: from.searchParams });
        } else {
          const item = await fetchItemLine(projectId, itemId, false, { signal }).catch((error: unknown) => {
            if (isTakeoffApiError(error) && error.status === 404) return null;
            throw error;
          });
          if (signal.aborted || current().href !== from.href) return CANCELLED;
          if (!item || item.projectId !== projectId.toLowerCase() || item.line.itemId !== itemId) return { erreur: TAKEOFF_TOOL_NOT_FOUND };
          href = itemTableLineDetailHref(projectId, item.line, from.searchParams);
        }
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
          ...offeredDecisions(detail),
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

function TakeoffToolRegistration({ projectId, tenantId, userId, enabled, store, atelierMode }: {
  projectId: string; tenantId: string; userId: string; enabled: boolean; store: ViewStore; atelierMode: AtelierMode;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const review = useMemo(() => createTakeoffReviewController(projectId, router, store), [projectId, router, store]);
  // A refusal of the page's own controller (the list not shown in time) that no screen of the page says: said here.
  const [templatesNotice, setTemplatesNotice] = useState("");
  const templates = useMemo(() => {
    const controller = createItemTemplatePreviewController(projectId, router, store);
    return { ...controller, async open(target: ItemTemplatePreviewTarget, signal: AbortSignal) {
      setTemplatesNotice("");
      const shown = await controller.open(target, signal);
      if ("refusal" in shown && shown.silent) setTemplatesNotice(shown.refusal);
      return shown;
    } };
  }, [projectId, router, store]);
  const mode = inAtelier(params) ? atelierMode : undefined;
  const sdkPilot = mode === "sdk";
  const scoped = atelierMode !== undefined;
  const scope = useSyncExternalStore(store.subscribe, () => mode ? store.read().atelierScope ?? null : null, () => null);
  const tools = useMemo(() => [
    ...makeTools(projectId, router, store, mode, scoped, scope),
    // The review's and the item templates' tools (TI-741) are WebMCP's, never the atelier pilot's alone.
    ...(enabled ? [...takeoffReviewWebMcpTools(review), ...itemTemplateReadWebMcpTools(tenantId, userId), itemTemplatePreviewWebMcpTool(templates)] : []),
  ], [projectId, tenantId, userId, router, store, review, templates, mode, enabled, scoped, scope]);
  const onPage = pathname === review.pathname && !params.has(EARLIER_ANALYSIS_PARAM);
  useWebMcpTools((enabled || sdkPilot) && onPage && (!mode || scope !== null), tools);
  // The assistant's card and its written and spoken tools follow the same page (no assistant: no dock, nothing declared).
  const dock = useDashboardAssistant();
  const registerReview = dock?.registerTakeoffReview;
  useEffect(() => {
    if (registerReview && onPage) return registerReview({ pathname: review.pathname, controller: review });
  }, [registerReview, onPage, review]);
  // The written assistant's and the voice's preview of a template: run here, on this affaire's page only.
  const registerTemplates = dock?.registerItemTemplatePage;
  useEffect(() => {
    if (!registerTemplates || !onPage) return;
    return registerTemplates({ pathname: templates.pathname, run(workflow) {
      if (workflow.kind !== "item_template_preview" || workflow.projectId !== templates.projectId) return false;
      void templates.open(workflow, AbortSignal.timeout(60_000));
      return true;
    } });
  }, [registerTemplates, onPage, templates]);
  return templatesNotice && onPage ? <Alert variant="warning" className="mb-4">
    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
      <span>Demande de l’assistant refusée : {templatesNotice}</span>
      <Button type="button" variant="ghost" size="xs" onClick={() => setTemplatesNotice("")}>Fermer</Button>
    </AlertDescription>
  </Alert> : null;
}

/**
 * The takeoff page's views (takeoff-tool-view), its WebMCP tools (`enabled`, MERGEONE_WEBMCP), the assistant's guided
 * review of the gaps, which reads the same views, and the preview of an item template's application (TI-741).
 */
export function TakeoffPageTools({ projectId, tenantId, userId, enabled, atelierMode, children }: {
  projectId: string; tenantId: string; userId: string; enabled: boolean; atelierMode?: AtelierMode; children: ReactNode;
}) {
  const [store] = useState(createTakeoffToolViewStore);
  return (
    <TakeoffToolViewContext.Provider value={store}>
      <Suspense fallback={null}>
        <TakeoffToolRegistration projectId={projectId} tenantId={tenantId} userId={userId} enabled={enabled} store={store} atelierMode={atelierMode} />
      </Suspense>
      <TakeoffBrowserToolsEnabledContext.Provider value={enabled}>{children}</TakeoffBrowserToolsEnabledContext.Provider>
    </TakeoffToolViewContext.Provider>
  );
}
