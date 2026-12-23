"use client";

import type { ReactNode, RefObject } from "react";
import { ChevronDown, ChevronUp, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { workspaceContent } from "@/components/workspace";
import { COUNT_FORMAT } from "@/lib/format/fr";
import { compactSearchText, isReadableSheet, PLAN_SEARCH_MIN_LENGTH, type PlanSearchGroup, type PlanSearchHit, type PlanSearchSheet } from "@/lib/takeoff/plan-search";

import type { PlanSearchIndexSnapshot } from "./plan-search-index";

/** Hits listed at most: « Précédent » and « Suivant » still go through every one. */
const LISTED_HITS = 300;

const plural = (count: number, word: string) => `${COUNT_FORMAT.format(count)} ${word}${count > 1 ? "s" : ""}`;
const seconds = (ms: number) => (ms / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 });

/**
 * The search's panel: the query, « Précédent » / « Suivant », the hits by sheet, and the sheets it cannot read. With
 * `field` false, the query's field stands elsewhere (the poste detail's search over its plan, ItemDetailPlanSearch): the
 * panel keeps its help, the steps and what was found.
 */
export function PlanSearchPanel({ inputRef, query, setQuery, groups, hits, current, index, sheets, go, step, back, blocked = null,
  field = true, imageSearch, openDefinitions }: {
  openDefinitions?: () => void;
  /** `read`: the share read of each scan, 1 once whole. */
  imageSearch?: { current: string; read: ReadonlyMap<string, number>; action: ReactNode };
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (value: string) => void;
  groups: readonly PlanSearchGroup[];
  hits: readonly PlanSearchHit[];
  current: PlanSearchHit | null;
  index: PlanSearchIndexSnapshot;
  sheets: readonly PlanSearchSheet[];
  go: (hit: PlanSearchHit) => void;
  step: (by: 1 | -1) => void;
  back: { name: string; hint?: string; go: () => void } | null;
  /** Another sheet cannot be opened meanwhile (a room in progress on `pageId`), and why. */
  blocked?: { pageId: string | null; reason: string } | null;
  field?: boolean;
}) {
  const read = index.indexes.size + index.failed.size;
  const searched = compactSearchText(query).length >= PLAN_SEARCH_MIN_LENGTH;
  const scans = [...imageSearch?.read ?? []], unfinished = scans.some(([, share]) => share < 1);
  // The open page says itself how far its scan is read.
  const others = scans.filter(([id]) => !(imageSearch?.action && id === imageSearch.current));
  const scanCount = others.length, partly = others.filter(([, share]) => share < 1).length;
  // A scan has its own action or a labelled result. Keep the warning when
  // recognition returned nothing, without timing OCR with the PDF text clock.
  const reading = index.running || index.ms === null;
  const showSummary = reading || (scanCount ? !groups.some(group => group.scan) : !imageSearch?.action);
  const position = current ? hits.indexOf(current) + 1 : 0;
  const unreadable = back?.hint ? [] : sheets.filter((sheet) => {
    if (imageSearch?.read.has(sheet.id) || (imageSearch?.current === sheet.id && imageSearch.action)) return false;
    const entry = index.indexes.get(sheet.id);
    return entry ? !isReadableSheet(entry) : index.failed.has(sheet.id);
  });
  const reachable = blocked ? hits.filter((hit) => hit.sheetId === blocked.pageId) : hits;
  let listed = 0;
  return (
    <div className={`${workspaceContent.body} flex flex-col gap-4`} data-plan-search>
      <form role={field ? "search" : undefined} aria-label={field ? "Rechercher dans les plans" : undefined} className="flex flex-col gap-2"
        onSubmit={(event) => event.preventDefault()}>
        {field ? <>
          <label className="text-sm font-medium" htmlFor="recherche-plans-texte">Texte à trouver</label>
          <div className="flex items-center gap-2">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <Input ref={inputRef} id="recherche-plans-texte" size="sm" type="search" autoComplete="off" spellCheck={false}
              placeholder="Repère, réseau, DN…" value={query} onChange={(event) => setQuery(event.target.value)}
              aria-describedby="recherche-plans-aide"
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                step(event.shiftKey ? -1 : 1);
              }} />
          </div>
        </> : null}
        {!back?.hint && !openDefinitions && <p id="recherche-plans-aide" className="text-xs text-muted-foreground">
          Ctrl+F ou ⌘+F. Majuscules, accents et espaces ignorés. Entrée : résultat suivant.
        </p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="outline" disabled={!reachable.length} onClick={() => step(-1)}><ChevronUp aria-hidden="true" />Précédent</Button>
          <Button size="xs" variant="outline" disabled={!reachable.length} onClick={() => step(1)}><ChevronDown aria-hidden="true" />Suivant</Button>
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {!searched ? null : hits.length === 0 ? (index.running ? "Aucun résultat pour l’instant"
              : unfinished ? "Aucun résultat pour l’instant" : imageSearch?.action ? "Aucun résultat dans le texte" : "Aucun résultat")
              : position ? `Résultat ${COUNT_FORMAT.format(position)} / ${COUNT_FORMAT.format(hits.length)}`
                : `${plural(hits.length, "résultat")} sur ${plural(groups.length, "feuille")}`}
          </span>
        </div>
        {openDefinitions && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span role="status">Plusieurs libellés pour ce repère</span>
            <Button size="xs" variant="secondary" onClick={openDefinitions}>Voir les définitions</Button>
          </div>
        )}
      </form>
      {showSummary && !back?.hint && (reading || !openDefinitions) && <p className="text-xs text-muted-foreground" role="status">
        {index.running || index.ms === null
          ? `Lecture du texte des plans… ${COUNT_FORMAT.format(read)} / ${plural(index.total, "feuille")}`
          : scanCount ? `${plural(index.total, "feuille")} lue${index.total > 1 ? "s" : ""} · ${partly ? `${plural(partly, "scan")} lu${partly > 1 ? "s" : ""} en partie` : `${plural(scanCount, "scan")} à vérifier`}`
          : `${plural(index.total, "feuille")} lue${index.total > 1 ? "s" : ""} en ${seconds(index.ms)} s`}
      </p>}
      {imageSearch?.action}
      {blocked && (back || (searched && hits.length > reachable.length)) && <p className="text-xs text-muted-foreground" role="status">{blocked.reason}</p>}
      {back?.hint ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span role="status" className="font-medium">{back.hint}</span>
          <Button size="xs" variant="secondary" disabled={Boolean(blocked)} onClick={back.go}>Revenir à {back.name}</Button>
        </div>
      ) : back && (
        <div className="flex flex-col gap-1 rounded-control border border-border p-2 text-xs">
          <p>Feuille ouverte depuis la recherche, en lecture seule.</p>
          <Button size="xs" variant="secondary" disabled={Boolean(blocked)} onClick={back.go}>Revenir à {back.name}</Button>
        </div>
      )}
      {searched && groups.map(({ sheet, hits: sheetHits, scan }) => (
        <section key={sheet.id} aria-label={sheet.name} className="flex flex-col gap-1">
          <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
            <span className="min-w-0 break-words">{sheet.name}</span>
            {scan && <span className="text-xs font-normal text-muted-foreground">{(imageSearch?.read.get(sheet.id) ?? 1) < 1 ? "Scan lu en partie" : "Scan à vérifier"}</span>}
            {sheet.level && <span className="text-xs font-normal text-muted-foreground">Niveau {sheet.level}</span>}
            {(!back?.hint || sheetHits.length > 1) && <span className="text-xs font-normal text-muted-foreground">{plural(sheetHits.length, "résultat")}</span>}
          </h3>
          <ul className="flex flex-col">
            {sheetHits.map((hit) => {
              if (++listed > LISTED_HITS) return null;
              const shown = hit.id === current?.id;
              return (
                <li key={hit.id}>
                  <Button size="sm" variant="ghost" aria-current={shown || undefined} onClick={() => go(hit)}
                    disabled={Boolean(blocked) && hit.sheetId !== blocked?.pageId}
                    className={`${back?.hint ? "h-auto min-h-8 py-1 " : ""}w-full justify-start px-2 text-left font-normal text-foreground ${shown ? "bg-warning-light" : ""}`}>
                    <span className={back?.hint ? "min-w-0 flex-1 whitespace-normal break-words" : "min-w-0 flex-1 truncate"}>{hit.text}</span>
                    {hit.zone && <Badge size="sm" variant="outline">{hit.zone}</Badge>}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {searched && listed > LISTED_HITS && (
        <p className="text-xs text-muted-foreground">Seuls les {COUNT_FORMAT.format(LISTED_HITS)} premiers résultats sont listés ; « Suivant » les parcourt tous.</p>
      )}
      {unreadable.length > 0 && (
        <section aria-label="Feuilles non lues" className="flex flex-col gap-1 text-xs text-muted-foreground">
          {unreadable.map((sheet) => (
            <p key={sheet.id}>{sheet.name} — {index.failed.has(sheet.id) ? "Plan indisponible pour la recherche" : "Feuille sans texte lisible"}</p>
          ))}
        </section>
      )}
    </div>
  );
}
