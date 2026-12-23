"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Layers } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { TaskDialogContent, TaskOutcome, TaskSection } from "@/components/ui/task-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { callTakeoffApi, isTakeoffApiError, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { parseItemTemplateAgentRef } from "@/lib/assistant/item-template-contract";
import { modalDialogOpen } from "@/lib/modal-dialog";
import { itemListTemplateResultSchema, type ItemListTemplateChoice, type ItemListTemplatePreview, type ItemListTemplateRequest } from "@/lib/takeoff/item-list-template-contracts";
import { UiAgentBridge } from "@/components/webmcp/UiAgentBridge";
import { useRefreshItemList } from "./TakeoffItemListActions";
import { ITEM_TEMPLATE_PREVIEW_CANCELLED, useTakeoffToolView, type TakeoffToolTemplatePreview, type TakeoffToolTemplateRequest } from "./takeoff-tool-view";

type Option = { source: ItemListTemplateChoice; title: string };

function keyOf(source: ItemListTemplateChoice) {
  return source.kind === "personal" ? source.template_id : source.template_key;
}

/** The option a reference of lister_gabarits names (`entreprise:…`, `personnel:…`), among those the dialog offers. */
function optionNamed(options: Option[] | null, gabarit: string) {
  const ref = parseItemTemplateAgentRef(gabarit);
  if (!ref) return undefined;
  return options?.find(({ source }) => ref.kind === "company"
    ? source.kind === "company" && source.template_key === ref.key
    : source.kind === "personal" && source.template_id === ref.id);
}

export const ITEM_TEMPLATE_PREVIEW_OPEN = "Un aperçu de gabarit est déjà ouvert : confirmez-le ou fermez-le d’abord.";
const BUSY = "Une demande sur les gabarits est déjà en cours.";
const OTHER_DIALOG = "Une fenêtre est déjà ouverte sur la page : fermez-la d’abord.";
const TEMPLATE_CHANGED = "Le gabarit a changé de version. Actualisez la page et demandez un nouvel aperçu.";
const LIST_CHANGED = "La liste des postes a changé. Demandez un nouvel aperçu.";
const UNEXPECTED_RESULT = "Réponse inattendue. Rechargez la liste des postes.";

/**
 * « Postes à mesurer » without the dialog that applies a template (TI-741): an agent's request to preview one shows on
 * the page why none applies here (no right to write the list, a usable DPGF that provides it, a list that did not load).
 */
export function ItemTemplatesUnavailable({ reason }: { reason: string }) {
  const [shown, setShown] = useState(false);
  const view = useMemo(() => ({
    open: async (): Promise<TakeoffToolTemplatePreview> => {
      setShown(true);
      return { refusal: reason };
    },
  }), [reason]);
  useTakeoffToolView("templates", view);
  return shown ? <p role="status" className="text-sm">{reason}</p> : null;
}

function TemplateOptions({ options, selected, onSelect, disabled }: {
  options: Option[]; selected: Option | undefined; onSelect: (option: Option) => void; disabled: boolean;
}) {
  return <ul className="space-y-2">
    {options.map(option => {
      const key = keyOf(option.source);
      const active = selected && selected.source.kind === option.source.kind && keyOf(selected.source) === key;
      return <li key={key}>
        <Button type="button" variant="outline" aria-pressed={Boolean(active)} aria-label={option.title}
          className="h-auto min-h-12 w-full justify-start gap-4 whitespace-normal px-4 py-2 text-left aria-pressed:border-primary aria-pressed:bg-primary/5"
          disabled={disabled} onClick={() => onSelect(option)}>
          <span className="min-w-0 flex-1 break-words">{option.title}</span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground">Version {option.source.template_revision}</span>
          {active && <Check aria-hidden="true" className="text-primary" />}
        </Button>
      </li>;
    })}
  </ul>;
}

/**
 * What the list becomes, read first: its count once applied, the postes added beside those of the affaire kept, the
 * template applied; then each section of the template, line by line, with what happens to it.
 */
function TemplatePreview({ preview }: { preview: ItemListTemplatePreview }) {
  const sectionId = useId();
  const count = preview.sections.reduce((sum, section) => sum + section.lines.filter(line => line.change === "added").length, 0);
  const kept = preview.retained_count;
  const total = count + kept;
  return <>
    <TaskOutcome label="Ce que devient la liste des postes"
      figure={{ label: "Liste après application", value: String(total), unit: total > 1 ? "postes" : "poste",
        note: `${count} poste${count > 1 ? "s" : ""} à ajouter · ${kept} poste${kept > 1 ? "s" : ""} de l’affaire à conserver` }}
      segments={[{ value: count, tone: "ink", label: "À ajouter" }, { value: kept, tone: "soft", label: "Conservés" }]}
      barLabel="Postes ajoutés et conservés"
      details={[
        // Whole, wrapping: before confirming, the member reads which template is applied.
        { term: "Gabarit", value: <span className="break-words">{preview.source.title}</span>, mono: false },
        { term: "Origine", value: preview.source.kind === "personal" ? "Gabarit personnel" : "Gabarit de l’entreprise", mono: false },
        { term: "Version", value: String(preview.source.version) },
      ]} />
    {preview.sections.map((section, index) => <TaskSection key={index} id={`${sectionId}-${index}`} title={section.title}>
      <ul className="divide-y divide-border-subtle border-y border-border-subtle text-sm">
        {section.lines.map((line, i) => <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-2">
          <span className="min-w-0 break-words">{line.label}</span>
          <span className={line.unit ? "typo-data text-right" : "text-right text-muted-foreground"}>{line.unit ?? "Unité à préciser"}</span>
          <span className="col-span-2 text-xs text-muted-foreground">
            {line.ambiguous_match ? "Plusieurs correspondances possibles. Ce poste sera ajouté séparément."
              : line.change === "added" ? "À ajouter" : line.change === "unit_conflict"
              ? `Unité conservée dans l’affaire · ${line.current_unit ?? "À préciser"}` : "Déjà dans l’affaire"}
            {line.current_label && ` · Désignation conservée : ${line.current_label}`}
          </span>
        </li>)}
      </ul>
    </TaskSection>)}
  </>;
}

export function ApplyItemTemplateDialog({ projectId, options, unavailable = [], uiAgent = false }: {
  projectId: string;
  options: Option[] | null;
  unavailable?: Array<ItemListTemplateChoice["kind"]>;
  /** The browser's agent reads the open dialog through the UI SDK bridge (MERGEONE_UI_AGENT, on unless 0). */
  uiAgent?: boolean;
}) {
  const refresh = useRefreshItemList(projectId);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"personal" | "company">("personal");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<ItemListTemplatePreview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** Why an agent's request was refused while the dialog is open: said in the dialog, where the member looks. */
  const [agentNotice, setAgentNotice] = useState("");
  const [pending, setPending] = useState(false);
  /** The preview shown was opened by the assistant or the browser's agent, not by the member's « Voir l’aperçu ». */
  const [fromAgent, setFromAgent] = useState(false);
  const busy = useRef(false);
  const intent = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const noteId = useId();
  const personal = options?.filter(option => option.source.kind === "personal") ?? [];
  const company = options?.filter(option => option.source.kind === "company") ?? [];
  const selected = (tab === "personal" ? personal : company).find(option => keyOf(option.source) === selectedKey);
  function openChange(next: boolean) {
    if (busy.current) return;
    if (next) {
      setTab(personal.length ? "personal" : "company");
      setSelectedKey(null);
      setPreview(null);
      setNotice("");
      setError("");
      setFromAgent(false);
      intent.current = null;
    }
    setAgentNotice("");
    setOpen(next);
  }
  function requestTemplate(request: ItemListTemplateRequest, signal?: AbortSignal) {
    return callTakeoffApi(`/api/affaires/${projectId}/takeoff/item-list/templates`,
      { method: "POST", body: JSON.stringify(request), signal }, itemListTemplateResultSchema,
      "La réponse du serveur n’est pas arrivée. Vous pouvez réessayer.",
      request.kind === "confirm" ? TAKEOFF_WRITE_REQUEST_TIMEOUT_MS : TAKEOFF_READ_REQUEST_TIMEOUT_MS);
  }
  function showPreview(result: ItemListTemplatePreview) {
    setPreview(result);
    intent.current = null;
    requestAnimationFrame(() => heading.current?.focus());
  }
  function setRequestPending(value: boolean) {
    busy.current = value;
    setPending(value);
  }
  /** Sends the member's choice, or the confirmation of the preview shown. */
  async function send(request: ItemListTemplateRequest) {
    setRequestPending(true);
    setError("");
    try {
      const result = await requestTemplate(request);
      if (result.kind === "preview" && request.kind === "preview") {
        showPreview(result);
        return;
      }
      if (result.kind === "recorded" && request.kind === "confirm") {
        setOpen(false);
        setNotice("Gabarit appliqué à la liste des postes.");
        await refresh();
        return;
      }
      setError(UNEXPECTED_RESULT);
    } catch (failure) {
      const message = userErrorMessage(failure, "Impossible d’appliquer le gabarit.");
      setError(message);
      if (isTakeoffApiError(failure) && [403, 404, 409].includes(failure.status)) {
        setPreview(null);
        setSelectedKey(null);
        setFromAgent(false);
        intent.current = null;
        await refresh();
      }
    } finally {
      setRequestPending(false);
    }
  }
  async function submit() {
    if (busy.current || !selected) return;
    setAgentNotice("");
    // The member's own « Voir l’aperçu »: no longer the preview the assistant asked for.
    if (!preview) setFromAgent(false);
    if (preview) {
      const intentKey = intent.current ??= crypto.randomUUID();
      await send({ kind: "confirm", review_token: preview.review_token, intent_key: intentKey });
    } else await send({ kind: "preview", source: selected.source });
  }
  /**
   * The preview of the template an agent names (TI-741): the dialog opens on it as the member's « Voir l’aperçu » would,
   * with the same request and the same right; it never confirms. Refused while a request runs, while a preview is
   * already shown, or over another window of the page: its refusal shows beside the button.
   */
  async function openForAgent({ target, signal, isCurrent }: TakeoffToolTemplateRequest): Promise<TakeoffToolTemplatePreview> {
    const refuse = (refusal: string) => {
      if (open) setAgentNotice(refusal);
      else setNotice(refusal);
      return { refusal };
    };
    const atRequestedView = () => !signal.aborted && isCurrent();
    const cancelled = { refusal: ITEM_TEMPLATE_PREVIEW_CANCELLED, silent: true } as const;
    if (!atRequestedView()) return cancelled;
    if (busy.current) return refuse(BUSY);
    if (open && preview) return refuse(ITEM_TEMPLATE_PREVIEW_OPEN);
    if (!open && modalDialogOpen()) return refuse(OTHER_DIALOG);
    if (!options) return refuse("Les gabarits sont indisponibles dans cette affaire.");
    const option = "source" in target
      ? options.find(({ source }) => source.kind === target.source.kind && keyOf(source) === keyOf(target.source)
        && source.template_revision === target.source.template_revision)
      : optionNamed(options, target.gabarit);
    if (!option) return refuse("source" in target ? TEMPLATE_CHANGED
      : "Ce gabarit n’est pas proposé dans cette affaire. Rechargez la page s’il vient d’être créé ou modifié.");

    setRequestPending(true);
    try {
      const result = await requestTemplate({ kind: "preview", source: option.source }, signal);
      if (!atRequestedView()) return cancelled;
      if (result.kind !== "preview") return refuse(UNEXPECTED_RESULT);
      if (result.source.kind !== option.source.kind || result.source.version !== option.source.template_revision) return refuse(TEMPLATE_CHANGED);
      if ("source" in target && result.expected_revision !== target.expectedListRevision) return refuse(LIST_CHANGED);
      if (!open && modalDialogOpen()) return refuse(OTHER_DIALOG);
      setTab(option.source.kind);
      setSelectedKey(keyOf(option.source));
      setError("");
      setNotice("");
      setAgentNotice("");
      setFromAgent(true);
      setOpen(true);
      showPreview(result);
      return { preview: result };
    } catch (failure) {
      if (!atRequestedView()) return cancelled;
      return refuse(userErrorMessage(failure, "Impossible d’ouvrir l’aperçu du gabarit."));
    } finally {
      setRequestPending(false);
    }
  }
  const agentOpen = useRef(openForAgent);
  useEffect(() => { agentOpen.current = openForAgent; });
  const view = useMemo(() => ({ open: (request: TakeoffToolTemplateRequest) => agentOpen.current(request) }), []);
  useTakeoffToolView("templates", view);

  return <div className="flex flex-wrap items-center gap-2">
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" leftIcon={<Layers aria-hidden="true" />} />}>Appliquer un gabarit</DialogTrigger>
      {/* The choice is described by what it asks, the preview by what the list becomes (its TaskOutcome). Before the
          confirmation, the footer's reassurance says what to check and what is kept, and describes the confirmation; a
          refusal or a lost answer takes its place. The assistant's refused request is said in the body, where it opened. */}
      <TaskDialogContent showCloseButton={!pending} titleRef={heading}
        title={preview ? "Aperçu de l’application" : "Appliquer un gabarit"}
        meta={preview
          ? <span className="min-w-0 break-words">{`${preview.source.kind === "personal" ? "Gabarit personnel" : "Gabarit de l’entreprise"} · ${preview.source.title}`}</span>
          : <DialogDescription className="m-0">Choisissez les postes à reprendre dans cette affaire.</DialogDescription>}
        bodyLabel={preview ? "Postes du gabarit" : "Gabarits proposés"}
        footerNoteId={noteId}
        footerReassurance={preview
          ? "Vérifiez les postes et les unités avant de confirmer. Les mesures, corrections et preuves de l’affaire sont conservées."
          : undefined}
        footerAlert={error ? <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert> : undefined}
        actions={<>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => openChange(false)}>Annuler</Button>
          {preview && <Button type="button" variant="outline" disabled={pending} onClick={() => {
            setPreview(null);
            setFromAgent(false);
            setAgentNotice("");
            setError("");
            intent.current = null;
            requestAnimationFrame(() => heading.current?.focus());
          }}>Retour aux gabarits</Button>}
          <Button type="button" disabled={!selected} loading={pending} onClick={() => void submit()}
            aria-describedby={preview ? noteId : undefined}
            data-agent-confirm={preview ? "Applique le gabarit à la liste des postes de l’affaire" : undefined}>
            {preview ? "Confirmer l’application" : "Voir l’aperçu"}
          </Button>
        </>}>
          {uiAgent && <UiAgentBridge />}
          {agentNotice && <p role="status" className="text-sm">Demande de l’assistant refusée : {agentNotice}</p>}
          {preview && fromAgent && <p className="text-sm text-muted-foreground">
            Aperçu ouvert à la demande de l’assistant. Rien n’est appliqué avant votre confirmation.
          </p>}
          {preview ? <TemplatePreview preview={preview} /> :
            <Tabs value={tab} onValueChange={value => {
              if (value !== "personal" && value !== "company") return;
              setTab(value);
              setSelectedKey(null);
              setError("");
            }}>
              <TabsList aria-label="Origine du gabarit">
                <TabsTrigger value="personal" disabled={pending}>Mes gabarits</TabsTrigger>
                <TabsTrigger value="company" disabled={pending}>Entreprise</TabsTrigger>
              </TabsList>
              <TabsContent value="personal" className="space-y-4 pt-2">
                {personal.length ? <TemplateOptions options={personal} selected={selected} disabled={pending}
                  onSelect={option => setSelectedKey(keyOf(option.source))} />
                  : <p className="text-muted-foreground">{options === null || unavailable.includes("personal") ? "Vos gabarits sont indisponibles." : "Vous n’avez pas encore de gabarit personnel."}</p>}
                <Link href="/dashboard/takeoff/gabarits" className="text-sm underline">Mes gabarits de postes</Link>
              </TabsContent>
              <TabsContent value="company" className="pt-2">
                {company.length ? <TemplateOptions options={company} selected={selected} disabled={pending}
                  onSelect={option => setSelectedKey(keyOf(option.source))} />
                  : <p className="text-muted-foreground">Le gabarit d’entreprise est indisponible.</p>}
              </TabsContent>
            </Tabs>}
      </TaskDialogContent>
    </Dialog>
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </div>;
}
