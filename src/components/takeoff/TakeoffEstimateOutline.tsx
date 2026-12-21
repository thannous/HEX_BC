"use client";

import { CircleAlert, Folder, FolderOpen, FolderPlus, ListTree, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { editEstimateOutlineAction, readEstimateOutlineAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { TakeoffOutlineDialogue, WorkDecision, type SaveOutline } from "./TakeoffOutlineDialogue";
import { TakeoffOutlinePlans } from "./TakeoffOutlinePlans";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";
import type { EstimateOutline, OutlineLine, OutlineSection } from "@/lib/takeoff/estimate-outline";
import { plural } from "@/lib/text/plural";
import { useTakeoffActivityFeed, viewerOfKey } from "./useTakeoffActivityFeed";
import { TakeoffOutlineEditor, type OpenOutlineEditor, type OutlineEdit } from "./TakeoffOutlineEditor";

type Props = {
  viewerKey: string;
  projectId: string;
  target: TakeoffAnalysisTarget;
  revision?: string;
  initiallyOpen?: boolean;
  checksOnSheet?: boolean;
  questionKey?: string;
};

const stageLabels = {
  first: "Contrôle en attente",
  controlled: "Contrôle effectué",
  fragment: "Relevé partiel",
  published: "Relevé publié",
  verified: "Vérifié en revue",
};

function WorkLine({ line, live, parent, edit }: { line: OutlineLine; live: boolean; parent: OutlineSection; edit?: OpenOutlineEditor }) {
  const decisions = parent.dialogue?.questions.filter(question => question.answer?.lineKey === line.key);
  return <li className="space-y-2 border-t border-border-subtle py-2 text-sm wrap-anywhere">
    <div className="flex items-baseline justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{line.title}</span>
        {line.recheck && <Badge variant="warning">À revoir avec la consigne</Badge>}
        {line.ambiguous && <Badge variant="warning">Classement à arbitrer</Badge>}
        {line.manual && <span className="text-xs text-muted-foreground">Classement confirmé</span>}
        {line.overlap ? <Badge variant="warning">Plans à recouper</Badge>
          : line.origins.length > 1 ? <span className="text-xs text-muted-foreground">Relevés à comparer</span>
          : !line.origins.length ? <span className="text-xs text-muted-foreground">
            {decisions?.length ? "À mesurer" : live ? "En attente de relevé" : "Aucune quantité relevée"}{line.unit && " · " + line.unit}
          </span> : null}
      </div>
      {edit && <Button variant="link" size="sm" aria-label={"Déplacer " + line.title}
        onClick={() => edit({ kind: "line", key: line.key, title: line.title, parent: parent.key })}>Déplacer</Button>}
    </div>
    {decisions?.map(q => <WorkDecision key={q.key} question={q} measured={!!line.origins.length} />)}
    {line.origins.map(origin => <div key={origin.key} className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1 text-xs sm:grid-cols-[1fr_auto_auto]">
      <span className="min-w-0 text-muted-foreground">
        {origin.name ?? "Document de l’analyse"}{origin.page !== null && " · p. " + origin.page}
      </span>
      <span className="order-last col-span-full sm:order-none sm:col-auto">
        <span className={origin.note ? "text-warning" : "text-muted-foreground"}>
          {origin.note ?? stageLabels[origin.stage]}
        </span>
      </span>
      <span className="text-end text-sm font-medium tabular-nums">
        {origin.quantity !== null ? QUANTITY_FORMAT.format(origin.quantity) : "À mesurer"}{origin.unit && " " + origin.unit}
      </span>
    </div>)}
  </li>;
}

type Folds = { save?: SaveOutline; revision?: number; questionKey?: string; open: (key: string) => boolean; change: (key: string, value: boolean) => void; edit?: OpenOutlineEditor };

function Chapter({ node, folds, live, depth = 0 }: { node: OutlineSection; folds: Folds; live: boolean; depth?: number }) {
  const expanded = folds.open(node.key);
  const Icon = expanded ? FolderOpen : Folder;
  return <div className="relative">
    {folds.edit && <Button variant="ghost" size="icon" className="absolute top-0 right-0 min-h-11 min-w-11"
      aria-label={"Organiser " + node.title} onClick={() => folds.edit?.({ kind: "section", node })}>
      <MoreHorizontal aria-hidden="true" />
    </Button>}
    <Disclosure className={folds.edit ? "[&>button]:w-[calc(100%-3rem)]" : undefined}
      open={expanded} onOpenChange={next => folds.change(node.key, next)}
      label={<span className="flex min-w-0 items-center gap-2 py-2 text-foreground">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <span className={depth ? "font-medium wrap-anywhere" : "font-semibold wrap-anywhere"}>{node.title}</span>
        {!expanded && !!node.dialogue?.pending && <Badge variant="warning">{plural(node.dialogue.pending, "question", "questions")}</Badge>}
      </span>} count={node.count}
      contentClassName={depth < 3 ? "ml-2 border-t-0 border-l border-border-subtle pt-0 pb-1 pl-2 sm:ml-4 sm:pl-4" : "border-t-0 pt-0 pb-1"}>
      {expanded && <>
        {(depth > 0 || node.lines.length > 0 || node.dialogue?.instruction || !!node.dialogue?.questions.length) &&
          <TakeoffOutlineDialogue node={node} revision={folds.revision ?? 0} save={folds.save} questionKey={folds.questionKey} />}
        {node.children.map(child => <Chapter key={child.key} node={child} folds={folds} live={live} depth={depth + 1} />)}
        {node.lines.length > 0 && <ul>{node.lines.map(line => <WorkLine key={line.key} line={line} live={live}
          parent={node} edit={folds.edit} />)}</ul>}
        {!node.count && !node.children.length && !node.dialogue?.questions.length &&
          <p className="text-xs text-muted-foreground">Aucun ouvrage classé ici.</p>}
      </>}
    </Disclosure>
  </div>;
}

function sectionKeys(rows: OutlineSection[]): string[] {
  return rows.flatMap(row => [row.key, ...sectionKeys(row.children)]);
}

function questionPath(nodes: OutlineSection[], key: string): string[] | null {
  for (const node of nodes) {
    if (node.dialogue?.questions.some(q => q.key === key)) return [node.key];
    const path = questionPath(node.children, key);
    if (path) return [node.key, ...path];
  }
  return null;
}

function Contents({ viewerKey, projectId, target, revision, folds, changeAll, checksOnSheet, questionKey }: Props & {
  folds: Folds; changeAll: (keys: string[]) => void;
}) {
  const feed = useTakeoffActivityFeed({ ...viewerOfKey(viewerKey), projectId });
  const [editing, setEditing] = useState<{ edit: OutlineEdit; expected: number } | null>(null);
  const { data, error, mutate, isValidating } = useSWR<EstimateOutline>(
    feed?.refused ? null : ["estimate-outline", viewerKey, projectId, target.kind, target.id],
    async () => unwrapTakeoffActionResult(await readEstimateOutlineAction(projectId, { kind: target.kind, id: target.id }, viewerKey)),
    { revalidateOnFocus: true, shouldRetryOnError: false },
  );
  // Follow the existing activity checks, including during a long plan with no job transition. No second clock.
  const signal = [feed?.marker, revision].join("|");
  const check = feed?.check;
  const last = useRef({ signal, check });
  const refused = feed?.refused || (error instanceof TakeoffActionError && [401, 403, 404].includes(error.status));
  useEffect(() => {
    if (isValidating || refused || document.hidden) return;
    if (last.current.signal === signal && (last.current.check === check || !(data?.live || error))) return;
    last.current = { signal, check };
    void mutate();
  }, [signal, check, refused, isValidating, data?.live, error, mutate]);
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!data || refused) return;
    const open = Object.entries(data.aliases ?? {}).filter(([alias]) => folds.open(alias));
    const path = questionKey && revealed.current !== questionKey ? questionPath(data.sections, questionKey) : null;
    if (!path && !open.length) return;
    if (path && questionKey) revealed.current = questionKey;
    changeAll([...new Set([...sectionKeys(data.sections).filter(folds.open), ...open.map(([, key]) => key), ...path ?? []])]);
  }, [data, questionKey, refused, changeAll, folds]);
  const save: SaveOutline | undefined = data?.canEdit && !error ? async (command, expected) => {
    try {
      await mutate(async () => unwrapTakeoffActionResult(
        await editEstimateOutlineAction(projectId, target, viewerKey, expected, command)), { revalidate: false });
      wakeAnalysisProgress();
    } catch (reason) {
      void mutate();
      throw reason;
    }
  } : undefined;
  if (refused) return <p role="alert">Cette lecture n’est plus accessible.</p>;
  const keys = sectionKeys(data?.sections ?? []);
  const expanded = keys.every(folds.open);
  const edit: OpenOutlineEditor | undefined = data?.canEdit && !error
    ? next => setEditing({ edit: next, expected: editing?.expected ?? data.revision }) : undefined;
  return <div className="space-y-4">
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
      {data ? "Dernière lecture affichée. Actualisation indisponible." : "Structure momentanément indisponible."}
      <Button variant="link" size="sm" onClick={() => void mutate()}>Réessayer</Button>
    </div>}
    {!data && !error && <p role="status" className="text-sm">Lecture des ouvrages…</p>}
    {data && <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
        <p role="status">{plural(data.count, "ouvrage", "ouvrages")} · {data.waiting ? "En attente de lancement"
          : data.live ? "En construction" : data.interrupted ? "Lecture incomplète" : "À valider en revue"}</p>
        {edit && <Button size="sm" variant="outline" onClick={() => edit({ kind: "new", parent: null })}>
          <FolderPlus aria-hidden="true" />Ajouter un chapitre
        </Button>}
        {keys.length > 0 && <Button variant="link" size="sm" className="min-h-11 px-0"
          onClick={() => changeAll(expanded ? [] : keys)}>{expanded ? "Tout replier" : "Tout déplier"}</Button>}
      </div>
      {data.controls?.map(stop => <div key={stop.job} role="status"
        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-muted px-4 py-2 text-sm">
        <div className="min-w-0 flex-1 basis-56 space-y-1 wrap-anywhere">
          <p className="flex items-center gap-2 font-semibold"><CircleAlert aria-hidden className="size-4 shrink-0 text-warning" />
            Contrôle interrompu · {stop.name}{stop.page && " · p. " + stop.page}</p>
          <p className="pl-6">{[stop.work, stop.reason].filter(Boolean).join(" · ") || "Relevé provisoire conservé"}</p>
        </div>
        {stop.canResume && !error && <Link prefetch={false} className="inline-flex min-h-10 items-center font-semibold text-primary underline"
          href={`/dashboard/affaires/${projectId}/takeoff?relirePlan=${stop.job}&reprendre=1`}>Reprendre le contrôle</Link>}
      </div>)}
      <TakeoffOutlinePlans projectId={projectId} viewerKey={viewerKey} data={data} save={save} refresh={() => void mutate()} />
      {questionKey && !questionPath(data.sections, questionKey) && !isValidating &&
        <p role="status">Cette question n’est plus en attente sur ce relevé.</p>}
      {editing && data.canEdit && <TakeoffOutlineEditor key={editing.edit.kind} edit={editing.edit} sections={data.sections}
        open={next => setEditing({ edit: next, expected: editing.expected })} close={() => setEditing(null)}
        save={async command => {
          try {
            const updated = await mutate(async () => unwrapTakeoffActionResult(
              await editEstimateOutlineAction(projectId, target, viewerKey, editing.expected, command)), { revalidate: false });
            if (updated && "parent" in command && command.parent) {
              const parent = command.parent;
              const open = new Set(keys.filter(folds.open));
              function reveal(nodes: OutlineSection[]): boolean {
                return nodes.some(node => {
                  if (node.key !== parent && !reveal(node.children)) return false;
                  open.add(node.key);
                  return true;
                });
              }
              reveal(updated.sections);
              changeAll([...open]);
            }
          } catch (reason) {
            void mutate();
            throw reason;
          }
        }} />}
      {data.interrupted && !data.controls?.length && <p className="text-sm text-warning">Les plans interrompus restent à vérifier à la reprise.</p>}
      {data.limited && <p className="text-sm text-warning">Aperçu partiel du plan en cours. Les autres ouvrages apparaîtront à la fin de sa lecture.</p>}
      {!checksOnSheet && !!data.checks?.length && <Disclosure label="Repères à recouper entre les vues" count={data.checks.length}>
        <ul className="divide-y divide-border-subtle">
          {data.checks.map(check => <li key={check.tag} className="space-y-1 py-2 text-sm wrap-anywhere">
            <strong>{check.tag} · {check.reasons.join(" · ")}</strong>
            {check.sources.map((source, index) => <p key={index} className="text-xs text-muted-foreground">{source}</p>)}
          </li>)}
        </ul>
      </Disclosure>}
      {data.sections.length ? <div className="divide-y divide-border-subtle border-t border-border-subtle">
        {data.sections.map(node => <Chapter key={node.key} node={node} folds={{ ...folds, edit, save, revision: data.revision, questionKey }} live={data.live} />)}
      </div> : <p className="py-2 text-sm text-muted-foreground">
        {data.live ? "Les premiers ouvrages apparaîtront ici au fil de la lecture des plans." : "Aucun ouvrage disponible pour cette lecture."}
      </p>}
    </>}
  </div>;
}

function Outline({ storage, ...props }: Props & { storage: string }) {
  const [shown, setShown] = useState(Boolean(props.initiallyOpen));
  const [opened, setOpened] = useState<string[]>([]);
  useEffect(() => {
    // Restore only opaque section keys, never quantities, names or plan content.
    try {
      const saved = JSON.parse(sessionStorage.getItem(storage) ?? "null");
      if (Array.isArray(saved?.keys)) setOpened(saved.keys.filter((key: unknown) => typeof key === "string"));
      if (saved?.shown) setShown(true);
    } catch { /* Session storage may be disabled. */ }
  }, [storage]);
  const save = useCallback((next: boolean, keys: string[]) => {
    setShown(next);
    setOpened(keys);
    try { sessionStorage.setItem(storage, JSON.stringify({ shown: next, keys })); } catch { /* Keep the view in memory. */ }
  }, [storage]);
  const expanded = new Set(opened);
  const folds: Folds = {
    open: key => expanded.has(key),
    change: (key, next) => save(true, next ? [...opened, key] : opened.filter(entry => entry !== key)),
  };
  return <section aria-label="Structure provisoire du devis" className="min-w-0 rounded-control border border-border bg-surface px-4 py-1">
    <Disclosure open={shown} onOpenChange={next => save(next, opened)}
      label={<span className="flex flex-wrap items-center gap-2 py-2">
        <ListTree className="size-4 text-primary" aria-hidden="true" />
        <span className="font-semibold text-foreground">Structure du devis</span>{" "}
        <Badge variant="info">Provisoire</Badge>
      </span>}>
      {shown && <Contents {...props} folds={folds} changeAll={keys => save(true, keys)} />}
    </Disclosure>
  </section>;
}

export function TakeoffEstimateOutline(props: Props) {
  const { projectId, viewerKey, target } = props;
  const storage = ["mergeone", "outline", viewerKey, projectId, target.kind, target.id].join(":");
  return <Outline key={storage} storage={storage} {...props} />;
}

export function OutlineDialog({ name, close, ...props }: Props & { name: string; close: () => void }) {
  return <Dialog open onOpenChange={next => { if (!next) close(); }}>
    <DialogContent size="xl" className="p-4 sm:p-6" initialFocus={props.questionKey ? "[data-outline-reply]" : undefined}>
      <DialogTitle className="pr-6 wrap-anywhere">{name}</DialogTitle>
      <TakeoffEstimateOutline {...props} initiallyOpen />
    </DialogContent>
  </Dialog>;
}
