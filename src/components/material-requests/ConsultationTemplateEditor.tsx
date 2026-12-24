"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { PlusIcon, RotateCcw, SaveIcon } from "lucide-react";

import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { ConsultationLine } from "@/lib/material-requests/consultation-message";
import {
  CONSULTATION_LINE_TEMPLATE_MAX,
  CONSULTATION_MESSAGE_TEMPLATE_MAX,
  consultationTemplateIssues,
  consultationTemplateRefusals,
  renderConsultationMessage,
  type ConsultationTemplate,
} from "@/lib/material-requests/consultation-template";

/**
 * The editor of a consultation message template (TI-691), shared by « Mon profil » (the member's own) and the
 * administration (the company's): the two texts, a menu for each that inserts a field where the cursor is, a preview of both
 * variants on invented lines, a reset and a save that says how it went.
 */

function sample(partial: Partial<ConsultationLine>): ConsultationLine {
  return {
    position: 1, quantity: null, unit: "u", designation: null, dimension: null, material: null, precision: null,
    originalText: null, reference: null, supplierSku: null, ...partial,
  };
}

/**
 * Invented lines: a reference known at the supplier, one unknown, one without a quantity, and one whose article is
 * sold by a usual packaging it is a whole number of (TI-690, {conditionnement}).
 */
const SAMPLE_LINES: ConsultationLine[] = [
  sample({ position: 1, quantity: 10, designation: "Coude 90°", dimension: "DN 50", material: "Inox 316L", supplierSku: "CD-50-316" }),
  sample({ position: 2, quantity: 4, designation: "Té égal", dimension: "DN 50", material: "Inox 316L" }),
  sample({ position: 3, quantity: null, unit: null, designation: "Collier isophonique", dimension: "Ø 22" }),
  sample({ position: 4, quantity: 18, unit: "ml", designation: "Tube cuivre", dimension: "Ø 22", usualPackaging: { label: "Barre", quantity: 6, unit: "ml" } }),
];
const SAMPLE = { affaireName: "Résidence des Tilleuls", deliveryPlace: "site" as const, lines: SAMPLE_LINES };

export type TemplateSaveResult = { ok: true } | { ok: false; message: string };

export function ConsultationTemplateEditor({
  initial,
  unavailable,
  savedAs,
  canReset,
  resetLabel,
  resetDone,
  onSave,
  onReset,
}: Readonly<{
  /** What the editor starts from: the template in force. */
  initial: ConsultationTemplate;
  /** Why nothing can be saved (the templates are not installed yet), or null. */
  unavailable?: string | null;
  /**
   * The template a save would only copy (the member has none of their own and has not changed the one in force):
   * « Enregistrer » waits for a change, so no copy of the company's template is frozen as theirs.
   */
  savedAs?: ConsultationTemplate | null;
  /** A template of this level is saved: « Rétablir » removes it. */
  canReset: boolean;
  resetLabel: string;
  /** What the success line says once reset. */
  resetDone: string;
  onSave: (template: ConsultationTemplate) => Promise<TemplateSaveResult>;
  /** Removes the saved template and answers the template then in force, shown in the editor. */
  onReset: () => Promise<({ ok: true; template: ConsultationTemplate }) | { ok: false; message: string }>;
}>) {
  const { text: uiText } = useUiLanguage();
  const ids = useId();
  const messageFields = [
    { token: "{affaire}", label: uiText("Affaire") },
    { token: "{fournisseur}", label: uiText("Fournisseur") },
    { token: "{lignes}", label: uiText("Lignes") },
    { token: "{livraison}", label: uiText("Livraison") },
  ] as const;

  const lineFields = [
    { token: "{quantité}", label: uiText("Quantité") },
    { token: "{désignation}", label: uiText("Désignation") },
    { token: "{référence}", label: uiText("Référence") },
    { token: "{ligne}", label: uiText("N° de ligne") },
    { token: "{conditionnement}", label: uiText("Conditionnement") },
  ] as const;

  const messageRef = useRef<HTMLTextAreaElement>(null);
  const lineRef = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState(initial.message);
  const [line, setLine] = useState(initial.line);
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const [status, setStatus] = useState<{ kind: "success"; action: "save" | "reset" } | { kind: "danger"; text: string } | null>(null);
  const draft: ConsultationTemplate = { message, line };
  const issues = consultationTemplateIssues(draft);
  const refusals = [
    ...consultationTemplateRefusals(draft),
    ...(message.trim() ? [] : ["Le modèle du message ne peut pas être vide."]),
    ...(line.trim() ? [] : ["Le modèle de ligne ne peut pas être vide."]),
    ...(message.length > CONSULTATION_MESSAGE_TEMPLATE_MAX ? [`Le modèle du message : ${CONSULTATION_MESSAGE_TEMPLATE_MAX} caractères au plus.`] : []),
    ...(line.length > CONSULTATION_LINE_TEMPLATE_MAX ? [`Le modèle de ligne : ${CONSULTATION_LINE_TEMPLATE_MAX} caractères au plus.`] : []),
  ];
  const unknown = [...issues.message.unknown, ...issues.line.unknown];
  // The profile holds several editors: none of them is the page's ink action.
  const personal = savedAs !== undefined;
  const unchanged = savedAs ? savedAs.message === message && savedAs.line === line : false;

  /** Where the caret goes once an inserted field is rendered: right after it, in the same field. */
  const caret = useRef<{ field: HTMLTextAreaElement; position: number } | null>(null);
  useLayoutEffect(() => {
    const pending = caret.current;
    if (!pending) return;
    caret.current = null;
    pending.field.focus();
    pending.field.setSelectionRange(pending.position, pending.position);
  }, [message, line]);

  function insert(target: RefObject<HTMLTextAreaElement | null>, value: string, set: (next: string) => void, token: string) {
    const field = target.current;
    const start = field?.selectionStart ?? value.length;
    const end = field?.selectionEnd ?? value.length;
    if (field) caret.current = { field, position: start + token.length };
    set(`${value.slice(0, start)}${token}${value.slice(end)}`);
    setStatus(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (refusals.length > 0 || unavailable || unchanged) return;
    setBusy("save");
    setStatus(null);
    const result = await onSave(draft);
    setBusy(null);
    setStatus(result.ok ? { kind: "success", action: "save" } : { kind: "danger", text: result.message });
  }

  async function reset() {
    setBusy("reset");
    setStatus(null);
    const result = await onReset();
    setBusy(null);
    if (!result.ok) {
      setStatus({ kind: "danger", text: result.message });
      return;
    }
    setMessage(result.template.message);
    setLine(result.template.line);
    setStatus({ kind: "success", action: "reset" });
  }

  const preview = (withReferences: boolean, supplierName: string, deliveryPlace: "site" | null) =>
    renderConsultationMessage({ ...SAMPLE, deliveryPlace, template: draft, withReferences, supplierName });

  return (
    <form noValidate onSubmit={(event) => void save(event)} className="@container flex min-w-0 flex-col gap-6">
      <div className="grid min-w-0 gap-6 @3xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldLabel htmlFor={`${ids}-message`}>Modèle du message</FieldLabel>
              <InsertField target={uiText("dans le message")} fields={messageFields} field={messageRef}
                onInsert={(token) => insert(messageRef, message, setMessage, token)} />
            </div>
            <Textarea
              ref={messageRef}
              id={`${ids}-message`}
              className="min-h-36 px-4 py-2 font-mono text-sm"
              value={message}
              aria-describedby={`${ids}-message-count ${ids}-syntax`}
              onChange={(event) => {
                setMessage(event.target.value);
                setStatus(null);
              }}
            />
            <p id={`${ids}-message-count`} className="text-xs text-muted-foreground">
              {message.length} / {CONSULTATION_MESSAGE_TEMPLATE_MAX} caractères · doit contenir {"{lignes}"}
            </p>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldLabel htmlFor={`${ids}-line`}>Modèle de chaque ligne</FieldLabel>
              <InsertField target={uiText("dans la ligne")} fields={lineFields} field={lineRef}
                onInsert={(token) => insert(lineRef, line, setLine, token)} />
            </div>
            <Textarea
              ref={lineRef}
              id={`${ids}-line`}
              className="min-h-16 px-4 py-2 font-mono text-sm"
              value={line}
              aria-describedby={`${ids}-line-count ${ids}-syntax`}
              onChange={(event) => {
                setLine(event.target.value);
                setStatus(null);
              }}
            />
            <p id={`${ids}-line-count`} className="text-xs text-muted-foreground">
              {line.length} / {CONSULTATION_LINE_TEMPLATE_MAX} caractères · doit contenir {"{désignation}"}
            </p>
          </div>

          <Disclosure label="Syntaxe des champs">
            <div id={`${ids}-syntax`} className="space-y-2 text-xs text-muted-foreground">
              <p>
                Un champ entre accolades est remplacé par sa valeur ; {"{lignes}"} ne s’écrit qu’une fois. Le texte entre
                crochets disparaît quand son champ est vide : <code className="text-foreground">[ (réf. {"{référence}"})]</code>.
              </p>
              <p>Une ligne dont les champs sont vides disparaît. En concurrence, la référence reste vide.</p>
              <p>
                {"{conditionnement}"} donne le nombre de colis ou de barres (« 3 barres de 6 ml ») quand il tombe juste.
              </p>
            </div>
          </Disclosure>

          {unknown.length > 0 ? (
            <Alert variant="warning">
              {`Champ inconnu, laissé tel quel dans le message : ${unknown.join(", ")}.`}
            </Alert>
          ) : null}
          {refusals.length > 0 ? (
            <ul aria-label="À corriger avant d’enregistrer" className="list-disc space-y-1 pl-6 text-sm font-medium text-danger">
              {refusals.map((sentence) => <li key={sentence}>{sentence}</li>)}
            </ul>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-4 self-start border-t border-border-subtle pt-4 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-6">
          <Preview title={uiText("Au fournisseur habituel (avec références)")} text={preview(true, "Négoce Alpha", "site")} />
          <Preview title={uiText("En concurrence (sans référence)")} text={preview(false, "Comptoir Bêta", null)} />
          <p className="text-xs text-muted-foreground">Lignes d’exemple, inventées.</p>
        </div>
      </div>

      {status ? (
        <Alert variant={status.kind}>
          {status.kind === "danger" ? status.text : status.action === "reset" ? resetDone : uiText("Modèle enregistré. Il s’applique aux prochains messages.")}
        </Alert>
      ) : null}
      {unchanged && !unavailable ? (
        <p className="text-xs text-muted-foreground">Modifiez le modèle pour enregistrer le vôtre.</p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        {canReset ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null || Boolean(unavailable)}
            loading={busy === "reset"}
            leftIcon={<RotateCcw aria-hidden="true" />}
            onClick={() => void reset()}
          >
            {resetLabel}
          </Button>
        ) : null}
        <Button
          type="submit"
          variant={personal ? "outline" : "primary"}
          disabled={busy !== null || refusals.length > 0 || Boolean(unavailable) || unchanged}
          loading={busy === "save"} leftIcon={<SaveIcon aria-hidden="true" />}>
          Enregistrer le modèle
        </Button>
      </div>
    </form>
  );
}

/** The fields of one text: the one picked lands where the cursor was, and the focus goes back there. */
function InsertField({
  target,
  fields,
  field,
  onInsert,
}: Readonly<{
  /** Which text: « dans le message ». */
  target: string;
  fields: readonly { token: string; label: string }[];
  field: RefObject<HTMLTextAreaElement | null>;
  onInsert: (token: string) => void;
}>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Insérer un champ ${target}`} render={<Button type="button" variant="outline" size="sm" />}>
        <PlusIcon aria-hidden="true" />
        Insérer un champ
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56" finalFocus={() => field.current}>
        {fields.map(({ token, label }) => (
          <DropdownMenuItem key={token} className="min-h-9 px-2" aria-label={`Insérer ${target} : ${label}`} onSelect={() => onInsert(token)}>
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Preview({ title, text }: Readonly<{ title: string; text: string }>) {
  const id = useId();
  return (
    <figure aria-labelledby={id} className="min-w-0 border-t border-border-subtle pt-4 first:border-t-0 first:pt-0">
      <figcaption id={id} className="mb-2 text-xs font-semibold text-foreground">{title}</figcaption>
      <pre aria-labelledby={id} className="whitespace-pre-wrap break-words font-sans text-sm text-foreground">{text}</pre>
    </figure>
  );
}
