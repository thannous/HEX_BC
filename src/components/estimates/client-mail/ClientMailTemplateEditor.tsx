"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PlusIcon, RotateCcwIcon, SaveIcon } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  CLIENT_MAIL_TEMPLATE_KEYS,
  PART_OF_KEY,
  clientMailTemplateKey,
  type ClientMailPersonalRecord,
  type ClientMailTemplateKey,
} from "@/lib/client-mail/contracts";
import {
  CLIENT_MAIL_DOCUMENT_LABELS,
  CLIENT_MAIL_DOCUMENT_TYPES,
  CLIENT_MAIL_FIELD_LABELS,
  CLIENT_MAIL_FIELDS,
  CLIENT_MAIL_MAX,
  SAMPLE_CLIENT_MAIL_FACTS,
  STANDARD_CLIENT_MAIL_SIGNATURE,
  clientMailFieldsOf,
  clientMailTextRefusals,
  renderClientMail,
  type ClientMailDocumentType,
  type ClientMailField,
} from "@/lib/client-mail/template";

/**
 * The editor of the client mail templates (TI-859), shared by « Mon profil » (the member's own, with their signature)
 * and the administration (the company's). One document type at a time: a subject and a body, fields picked from a
 * list and inserted where the cursor was, and a preview on invented data beside them. A text left as the level above
 * writes it is not saved: it keeps following that level.
 */

type EditorKey = ClientMailTemplateKey | "signature";
export type ClientMailEditorValues = Record<EditorKey, string>;
export type ClientMailEditorResult = { ok: true } | { ok: false; message: string };

export function ClientMailTemplateEditor({
  initial,
  inherited,
  inheritedLabel,
  withSignature,
  unavailable,
  canReset,
  resetLabel,
  onSave,
  onReset,
}: Readonly<{
  /** The texts in force at this level, shown in the fields. */
  initial: ClientMailEditorValues;
  /** What each text would be without this level: a field equal to it is saved as « follows ». */
  inherited: ClientMailEditorValues;
  /** How the level above is called on the fields that follow it. */
  inheritedLabel: (key: EditorKey) => string;
  /** The member's signature is edited too. */
  withSignature: boolean;
  /** Why nothing can be saved, or null. */
  unavailable?: string | null;
  /** Something is saved at this level: the reset removes it. */
  canReset: boolean;
  resetLabel: string;
  /** Saves what differs from the level above (null for a text that follows it). */
  onSave: (record: ClientMailPersonalRecord) => Promise<ClientMailEditorResult>;
  /** Removes this level and answers the texts then in force. */
  onReset: () => Promise<({ ok: true; values: ClientMailEditorValues }) | { ok: false; message: string }>;
}>) {
  const ids = useId();
  const [type, setType] = useState<ClientMailDocumentType>("preliminary");
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const [status, setStatus] = useState<{ kind: "success"; text: string } | { kind: "danger"; text: string } | null>(null);
  const [target, setTarget] = useState<EditorKey>("preliminary_body");
  const fields = useRef(new Map<EditorKey, HTMLInputElement | HTMLTextAreaElement>());
  const caret = useRef<{ key: EditorKey; position: number } | null>(null);

  const subjectKey = clientMailTemplateKey(type, "subject");
  const bodyKey = clientMailTemplateKey(type, "body");
  const shown: EditorKey[] = withSignature ? [subjectKey, bodyKey, "signature"] : [subjectKey, bodyKey];
  const keys: EditorKey[] = [...CLIENT_MAIL_TEMPLATE_KEYS, ...(withSignature ? ["signature" as const] : [])];
  const refusals = keys.flatMap((key) => (values[key] === inherited[key] ? [] : clientMailTextRefusals(PART_OF_KEY[key], values[key])
    .map((sentence) => (PART_OF_KEY[key] === "signature" ? sentence : `${CLIENT_MAIL_DOCUMENT_LABELS[key.startsWith("quote") ? "quote" : "preliminary"]} · ${sentence}`))));
  const dirty = keys.some((key) => values[key] !== saved[key]);
  const activeTarget = shown.includes(target) ? target : bodyKey;
  const insertable = new Set<ClientMailField>(clientMailFieldsOf(PART_OF_KEY[activeTarget]));

  // Where the caret goes once an inserted field is rendered: right after it, in the same field.
  useLayoutEffect(() => {
    const pending = caret.current;
    if (!pending) return;
    caret.current = null;
    const field = fields.current.get(pending.key);
    field?.focus();
    field?.setSelectionRange(pending.position, pending.position);
  }, [values]);

  function change(key: EditorKey, text: string) {
    setValues((current) => ({ ...current, [key]: text }));
    setStatus(null);
  }

  function insert(field: ClientMailField) {
    const key = activeTarget;
    const element = fields.current.get(key);
    const value = values[key];
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    const token = `{${field}}`;
    caret.current = { key, position: start + token.length };
    change(key, `${value.slice(0, start)}${token}${value.slice(end)}`);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (refusals.length > 0 || unavailable || !dirty) return;
    setBusy("save");
    setStatus(null);
    const record = Object.fromEntries([...CLIENT_MAIL_TEMPLATE_KEYS, "signature" as const]
      .map((key) => [key, keys.includes(key) && values[key] !== inherited[key] ? values[key] : null])) as ClientMailPersonalRecord;
    const result = await onSave(record);
    setBusy(null);
    if (result.ok) setSaved(values);
    setStatus(result.ok ? { kind: "success", text: "Modèles enregistrés." } : { kind: "danger", text: result.message });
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
    setValues(result.values);
    setSaved(result.values);
    setStatus({ kind: "success", text: "Textes rétablis." });
  }

  const preview = renderClientMail(
    { subject: values[subjectKey], body: values[bodyKey], signature: withSignature ? values.signature : STANDARD_CLIENT_MAIL_SIGNATURE },
    { ...SAMPLE_CLIENT_MAIL_FACTS, documentType: type },
  );

  const heading = (key: EditorKey, label: string) => (
    <div className="flex min-h-8 items-center justify-between gap-2">
      <Label htmlFor={`${ids}-${key}`}>{label}</Label>
      <span className="flex items-center gap-1">
        {values[key] !== inherited[key] ? <Badge variant="brand" size="sm">Personnalisé</Badge>
          // The usual case needs no word: only a text that comes from the company says so.
          : inheritedLabel(key) !== "Standard" ? <Badge variant="outline" size="sm">{inheritedLabel(key)}</Badge> : null}
        {values[key] === inherited[key] ? null : (
          <IconButton label={`${label} : revenir au texte ${inheritedLabel(key).toLowerCase()}`} size="icon-xs"
            icon={<RotateCcwIcon aria-hidden="true" />} onClick={() => change(key, inherited[key])} />
        )}
      </span>
    </div>
  );
  const bind = (key: EditorKey) => ({
    id: `${ids}-${key}`,
    value: values[key],
    maxLength: CLIENT_MAIL_MAX[PART_OF_KEY[key]],
    onFocus: () => setTarget(key),
    ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
      if (element) fields.current.set(key, element);
      else fields.current.delete(key);
    },
  });

  return (
    <form noValidate onSubmit={(event) => void save(event)} className="@container flex min-w-0 flex-col gap-6">
      <Tabs value={type} onValueChange={(value) => setType(value as ClientMailDocumentType)}>
        <div className="border-b border-border-subtle">
          <TabsList aria-label="Type de document" variant="line">
            {CLIENT_MAIL_DOCUMENT_TYPES.map((documentType) => (
              <TabsTrigger key={documentType} value={documentType}>{CLIENT_MAIL_DOCUMENT_LABELS[documentType]}</TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={type} className="mt-4 grid min-w-0 gap-6 @3xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              {heading(subjectKey, "Objet")}
              <Input {...bind(subjectKey)} onChange={(event) => change(subjectKey, event.target.value)} />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              {heading(bodyKey, "Message")}
              <Textarea {...bind(bodyKey)} className="min-h-56 px-4 py-2 text-sm leading-relaxed"
                onChange={(event) => change(bodyKey, event.target.value)} />
            </div>
            {withSignature ? (
              <div className="flex min-w-0 flex-col gap-1">
                {heading("signature", "Signature")}
                <Textarea {...bind("signature")} className="min-h-20 px-4 py-2 text-sm leading-relaxed"
                  onChange={(event) => change("signature", event.target.value)} />
              </div>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="self-start" />}>
                <PlusIcon aria-hidden="true" />
                Insérer un champ
              </DropdownMenuTrigger>
              {/* The field lands where the caret was, and the focus goes back there, not to this button. */}
              <DropdownMenuContent className="w-auto min-w-56" finalFocus={() => fields.current.get(activeTarget)}>
                {CLIENT_MAIL_FIELDS.map((field) => (
                  <DropdownMenuItem key={field} className="min-h-9 px-2" disabled={!insertable.has(field)} onSelect={() => insert(field)}>
                    {CLIENT_MAIL_FIELD_LABELS[field]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <p className="text-xs text-muted-foreground">
              Un passage entre crochets disparaît quand son champ est vide : <code className="text-foreground">[ – {"{objet des travaux}"}]</code>
            </p>
          </div>
          <figure aria-labelledby={`${ids}-preview`} className="min-w-0 self-start border-t border-border-subtle pt-4 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-6">
            <figcaption id={`${ids}-preview`} className="mb-4 text-xs font-semibold text-muted-foreground">Aperçu · données fictives</figcaption>
            <p className="mb-4 break-words text-sm font-semibold text-foreground" data-testid="client-mail-preview-subject">{preview.subject}</p>
            <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground" data-testid="client-mail-preview-body">{preview.body}</pre>
          </figure>
        </TabsContent>
      </Tabs>

      {refusals.length > 0 ? (
        <ul aria-label="À corriger avant d’enregistrer" className="list-disc space-y-1 pl-6 text-sm font-medium text-danger">
          {refusals.map((sentence) => <li key={sentence}>{sentence}</li>)}
        </ul>
      ) : null}
      {unavailable ? <Alert variant="info">{unavailable}</Alert> : status ? <Alert variant={status.kind}>{status.text}</Alert> : null}

      <div className="flex flex-wrap justify-end gap-2">
        {canReset ? (
          <Button type="button" variant="outline" disabled={busy !== null || Boolean(unavailable)} loading={busy === "reset"}
            leftIcon={<RotateCcwIcon aria-hidden="true" />} onClick={() => void reset()}>
            {resetLabel}
          </Button>
        ) : null}
        {/* The profile holds several editors: none of them is the page's ink action. */}
        <Button type="submit" variant={withSignature ? "outline" : "primary"} disabled={busy !== null || refusals.length > 0 || Boolean(unavailable) || !dirty}
          loading={busy === "save"} leftIcon={<SaveIcon aria-hidden="true" />}>
          Enregistrer les modèles
        </Button>
      </div>
    </form>
  );
}
