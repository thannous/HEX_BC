"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { CheckIcon, CopyIcon, DownloadIcon, FileTextIcon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";

import { readClientMailPreparationAction } from "@/app/dashboard/_actions/client-mail";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  CLIENT_MAIL_SETTINGS_ANCHOR,
  clientMailTextsOf,
  isClientMailDocumentType,
  resolveClientMailTexts,
  type ClientMailPdfState,
  type ClientMailPreparation,
} from "@/lib/client-mail/contracts";
import { clientMailFixes } from "@/lib/client-mail/fixes";
import {
  CLIENT_MAIL_DOCUMENT_LABELS,
  CLIENT_MAIL_DOCUMENT_TYPES,
  renderClientMail,
  type ClientMailDocumentType,
} from "@/lib/client-mail/template";

/**
 * The panel of « Préparer le mail » (TI-859): the version, the contact and the template retained, a subject and a
 * body to retouch and copy one by one, and the PDF to attach by hand. It reads when it opens and writes nothing:
 * no send, no draft in a mailbox, no status, no freeze. A text retouched by hand is replaced only after a yes.
 */

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; preparation: ClientMailPreparation };

type Draft = { subject?: string; body?: string };
type Replacement = { kind: "reset" } | { kind: "type"; type: ClientMailDocumentType };
type Copied = { part: "subject" | "body" | "email"; ok: boolean };

const PDF_BADGES: Record<"draft" | "issued", Record<ClientMailPdfState, { variant: BadgeProps["variant"]; label: string }>> = {
  draft: {
    ready: { variant: "success", label: "À jour" },
    stale: { variant: "warning", label: "Modifié depuis" },
    missing: { variant: "neutral", label: "À générer" },
  },
  issued: {
    ready: { variant: "success", label: "Émis" },
    stale: { variant: "danger", label: "Introuvable" },
    missing: { variant: "danger", label: "Introuvable" },
  },
};

export function PrepareClientMailSheet({
  versionId,
  open,
  onOpenChange,
}: Readonly<{ versionId: string; open: boolean; onOpenChange: (open: boolean) => void }>) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [type, setType] = useState<ClientMailDocumentType | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [copied, setCopied] = useState<Copied | null>(null);

  // Read at each opening: the affaire, its contact or the templates may have changed since.
  useEffect(() => {
    if (!open) return;
    let current = true;
    readClientMailPreparationAction({ versionId }).then(
      (result) => {
        if (!current) return;
        setLoad(result.ok ? { status: "ready", preparation: result.value } : { status: "error", message: result.message });
      },
      () => {
        if (current) setLoad({ status: "error", message: "Le mail n’a pas pu être préparé. Réessayez." });
      },
    );
    return () => {
      current = false;
    };
  }, [open, versionId, attempt]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl" data-testid="client-mail-panel">
        <SheetHeader className="border-b border-border-subtle pr-12">
          <SheetTitle>Préparer le mail</SheetTitle>
          <SheetDescription>À copier dans votre messagerie. Rien n’est envoyé d’ici.</SheetDescription>
        </SheetHeader>
        {load.status === "loading" ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">Préparation…</p>
        ) : load.status === "error" ? (
          <div className="flex flex-col items-start gap-4 p-4">
            <p role="alert" className="text-sm font-medium text-danger">{load.message}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => { setLoad({ status: "loading" }); setAttempt((value) => value + 1); }}>
              Réessayer
            </Button>
          </div>
        ) : (
          <Preparation
            preparation={load.preparation}
            type={type ?? load.preparation.version.documentType}
            draft={draft}
            replacement={replacement}
            copied={copied}
            onDraft={(change) => { setDraft((current) => ({ ...current, ...change })); setCopied(null); }}
            onAsk={setReplacement}
            onReplace={(next) => {
              if (next.kind === "type") setType(next.type);
              setDraft({});
              setReplacement(null);
              setCopied(null);
            }}
            onCopied={setCopied}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function Preparation({
  preparation,
  type,
  draft,
  replacement,
  copied,
  onDraft,
  onAsk,
  onReplace,
  onCopied,
}: Readonly<{
  preparation: ClientMailPreparation;
  type: ClientMailDocumentType;
  draft: Draft;
  replacement: Replacement | null;
  copied: Copied | null;
  onDraft: (change: Draft) => void;
  onAsk: (replacement: Replacement | null) => void;
  onReplace: (replacement: Replacement) => void;
  onCopied: (copied: Copied) => void;
}>) {
  const ids = useId();
  const { version, affaire, contact, issuer, pdf } = preparation;
  const texts = clientMailTextsOf(resolveClientMailTexts(type, preparation.templates, { personalSignature: issuer.isCaller }));
  const proposal = renderClientMail(texts, {
    documentType: type,
    contact,
    clientName: affaire.clientName,
    affaireName: affaire.name,
    workSubject: affaire.workSubject,
    estimateReference: affaire.estimateReference,
    versionNumber: version.number,
    issuer,
    companyName: preparation.companyName,
  });
  const subject = draft.subject ?? proposal.subject;
  const body = draft.body ?? proposal.body;
  const edited = subject !== proposal.subject || body !== proposal.body;
  const fixes = clientMailFixes(proposal.missing, preparation);
  const issued = version.status !== "draft";
  const pdfBadge = PDF_BADGES[issued ? "issued" : "draft"][pdf.state];
  const pdfAvailable = !issued || pdf.state === "ready";

  async function copy(part: Copied["part"], text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onCopied({ part, ok: true });
    } catch {
      onCopied({ part, ok: false });
    }
  }

  /** Replacing a retouched text asks first; an untouched proposal is simply replaced. */
  function ask(next: Replacement) {
    if (edited) onAsk(next);
    else onReplace(next);
  }

  const copyButton = (part: "subject" | "body", text: string, label: string) => (
    <Button type="button" variant="outline" size="sm" disabled={!text.trim()} onClick={() => void copy(part, text)}
      leftIcon={copied?.part === part && copied.ok ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}>
      {copied?.part === part && copied.ok ? "Copié" : label}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6 p-4">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Version</dt>
        <dd className="font-medium text-foreground" data-testid="client-mail-version">
          {[`V${version.number}`, affaire.estimateReference].filter(Boolean).join(" · ")}
        </dd>
        <dt className="text-muted-foreground">Pour</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-x-2" data-testid="client-mail-contact">
          {contact ? (
            <>
              <span className="font-medium text-foreground">{contact.name}</span>
              {contact.email ? (
                <>
                  <span className="min-w-0 break-all text-muted-foreground">{contact.email}</span>
                  <IconButton
                    label={copied?.part === "email" && copied.ok ? "Adresse copiée" : "Copier l’adresse"}
                    icon={copied?.part === "email" && copied.ok ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                    onClick={() => void copy("email", contact.email ?? "")}
                  />
                </>
              ) : <span className="text-muted-foreground">sans e-mail</span>}
            </>
          ) : issued ? (
            <span className="text-muted-foreground">Aucun interlocuteur sur ce document</span>
          ) : (
            <Link className="font-medium text-primary underline underline-offset-3" href={`/dashboard/affaires/${affaire.id}`}>
              Choisir un interlocuteur
            </Link>
          )}
        </dd>
        <dt><Label htmlFor={`${ids}-type`} className="font-normal text-muted-foreground">Modèle</Label></dt>
        <dd className="flex min-w-0 items-center gap-2">
          <NativeSelect
            id={`${ids}-type`}
            size="sm"
            wrapperClassName="max-w-56"
            value={type}
            onChange={(event) => {
              const next = event.target.value;
              if (isClientMailDocumentType(next) && next !== type) ask({ kind: "type", type: next });
            }}
          >
            {CLIENT_MAIL_DOCUMENT_TYPES.map((option) => (
              <option key={option} value={option}>{CLIENT_MAIL_DOCUMENT_LABELS[option]}</option>
            ))}
          </NativeSelect>
          <IconButton
            label="Modifier mes modèles"
            icon={<SlidersHorizontalIcon aria-hidden="true" />}
            render={<Link href={`/dashboard/profile#${CLIENT_MAIL_SETTINGS_ANCHOR}`} />}
          />
        </dd>
      </dl>

      {replacement ? (
        <div role="alertdialog" aria-labelledby={`${ids}-replace`} data-testid="client-mail-replace"
          className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-warning-border bg-warning-subtle px-4 py-2">
          <p id={`${ids}-replace`} className="text-sm font-medium text-foreground">Remplacer vos modifications ?</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onAsk(null)}>Garder</Button>
            <Button type="button" size="sm" onClick={() => onReplace(replacement)}>Remplacer</Button>
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${ids}-subject`}>Objet</Label>
          {copyButton("subject", subject, "Copier l’objet")}
        </div>
        <Input id={`${ids}-subject`} value={subject} onChange={(event) => onDraft({ subject: event.target.value })} />
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${ids}-body`}>Message</Label>
          {copyButton("body", body, "Copier le message")}
        </div>
        <Textarea id={`${ids}-body`} className="min-h-64 px-4 py-2 text-sm leading-relaxed" value={body}
          onChange={(event) => onDraft({ body: event.target.value })} />
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-xs text-muted-foreground">
            {copied && !copied.ok ? "Copie refusée par le navigateur : sélectionnez le texte et copiez-le à la main." : null}
          </p>
          {edited ? (
            <Button type="button" variant="ghost" size="sm" leftIcon={<RotateCcwIcon aria-hidden="true" />}
              onClick={() => onAsk({ kind: "reset" })}>
              Rétablir le texte proposé
            </Button>
          ) : null}
        </div>
      </div>

      {fixes.length > 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="client-mail-missing">
          <span className="font-medium text-foreground">Non renseigné : </span>
          {fixes.map((fix, index) => (
            <span key={fix.label}>
              {index > 0 ? " · " : null}
              {fix.href ? <Link className="text-primary underline underline-offset-3" href={fix.href}>{fix.label}</Link> : fix.label}
            </span>
          ))}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2 border-t border-border-subtle pt-4">
        <p className="text-sm font-medium text-foreground">PDF à joindre vous-même</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="client-mail-pdf">
          <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-all text-sm text-foreground">{pdf.filename}</span>
          <Badge variant={pdfBadge.variant} size="sm">{pdfBadge.label}</Badge>
          {pdfAvailable ? (
            <a className={buttonVariants({ variant: "outline", size: "sm", className: "ml-auto" })}
              href={`/dashboard/estimates/${version.id}/print/pdf?revision=${version.contentRevision}&download=1`}>
              <DownloadIcon aria-hidden="true" />Télécharger
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}
