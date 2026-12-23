"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { PageHeader } from "@/components/layout/page-header";
import { StateSign } from "@/components/ui/state-sign";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { ItemTemplateFamilies } from "./ItemTemplateFamilies";
import { ItemTemplateFileActions } from "./ItemTemplateFileActions";
import { itemTemplateImportedNotice } from "./ItemTemplateImportDialog";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { userErrorMessage } from "@/lib/http/user-error-message";
import {
  diffItemTemplateDefinitions,
  itemTemplateDefinitionSchema,
  type ItemTemplateDefinition,
} from "@/lib/takeoff/item-template";

type Props = {
  templateKey: string;
  /** usedLineIds: every identifier the template ever used, which a new line never takes. */
  published: { version: number; definition: ItemTemplateDefinition; publishedAt: string | null; usedLineIds: string[] };
  draft: { revision: number; token: string; definition: ItemTemplateDefinition } | null;
};

async function send(method: string, url: string, body: unknown) {
  const response = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { data?: { revision?: number; token?: string; version?: number };
    error?: { message?: string } } | null;
  if (!response.ok) throw new Error(payload?.error?.message ?? "Le gabarit n’a pas pu être enregistré.");
  return payload?.data ?? {};
}

/**
 * The template an administrator corrects: every line keeps its identifier (an item made from it keeps its identity in
 * every affaire), a new line gets a new one. The draft is saved on the version it started from; publishing it shows
 * first what it adds, removes and changes.
 */
export function ItemTemplateEditor({ templateKey, published, draft }: Props) {
  const router = useRouter();
  const { text: uiText } = useUiLanguage();
  const [definition, setDefinition] = useState<ItemTemplateDefinition>(draft?.definition ?? published.definition);
  const [revision, setRevision] = useState(draft?.revision ?? 0);
  const [token, setToken] = useState<string | null>(draft?.token ?? null);
  const [saved, setSaved] = useState(JSON.stringify(draft?.definition ?? published.definition));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [formReset, setFormReset] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // A file's lines never take an identifier the template used; those of the version published now stay theirs.
  const companyIds = useMemo(() => ({ usedLineIds: published.usedLineIds,
    publishedLineIds: published.definition.families.flatMap((family) => family.lines.map((line) => line.id)) }),
  [published.usedLineIds, published.definition]);
  const intent = useRef<string>(crypto.randomUUID());
  const dirty = JSON.stringify(definition) !== saved;
  const diff = useMemo(() => diffItemTemplateDefinitions(published.definition, definition), [definition, published.definition]);
  const validation = itemTemplateDefinitionSchema.safeParse(definition);
  const base = `/api/takeoff/item-templates/${templateKey}`;

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(userErrorMessage(failure, "Le gabarit n’a pas pu être enregistré."));
    } finally {
      setPending(false);
    }
  };
  const save = () => run(async () => {
    const result = await send("PUT", `${base}/draft`, { expected_token: token, base_version: published.version, definition });
    setRevision(result.revision ?? revision + 1);
    setToken(result.token ?? null);
    setSaved(JSON.stringify(definition));
    setNotice(null);
  });
  const publish = () => run(async () => {
    await send("POST", `${base}/publish`, { expected_token: token, intent_key: intent.current });
    intent.current = crypto.randomUUID();
    router.refresh();
  });
  const discard = () => run(async () => {
    await send("DELETE", `${base}/draft`, { expected_token: token });
    // The draft is gone: the editor starts again from the published version, as a reload would show it (the page keeps
    // the same key when the draft discarded was saved here: it was not there when the page was read).
    setDefinition(published.definition);
    setFormReset((reset) => reset + 1);
    setNotice(null);
    setSaved(JSON.stringify(published.definition));
    setRevision(0);
    setToken(null);
    intent.current = crypto.randomUUID();
    router.refresh();
  });

  const draftState = revision > 0 ? `Brouillon enregistré (révision ${revision}).` : "Aucun brouillon enregistré.";
  const changes = diff.added.length + diff.removed.length + diff.changed.length;
  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }]}
        title="Gabarit de postes"
        tag={<span className="flex flex-wrap gap-2">
          <Badge variant="neutral">Version {published.version} · publiée</Badge>
          {revision > 0 && <Badge variant="warning">Brouillon en cours</Badge>}
        </span>}
        description="Les postes proposés aux affaires sans DPGF. Une nouvelle version vaut pour les prochaines affaires ; une affaire existante se voit proposer l’écart."
      />
      <div className="space-y-2">
        <ItemTemplateFileActions definition={definition} company={companyIds} disabled={pending} onImport={(file) => {
          const imported = file.definition;
          setDefinition(imported);
          setFormReset((reset) => reset + 1);
          setNotice(itemTemplateImportedNotice(file, "company", uiText));
        }} />
        {notice && <p role="status" className="text-sm">{notice}</p>}
      </div>
      <ItemTemplateFamilies key={formReset} definition={definition} setDefinition={setDefinition} usedLineIds={published.usedLineIds} />
      <RegisterCard title="Aperçu de la publication" fact={`Version ${published.version + 1}`}>
        <p className="text-sm">
          Par rapport à la version {published.version} : {diff.added.length} ajouté{diff.added.length > 1 ? "s" : ""},{" "}
          {diff.removed.length} retiré{diff.removed.length > 1 ? "s" : ""}, {diff.changed.length} modifié
          {diff.changed.length > 1 ? "s" : ""}
        </p>
        {changes > 0 && <ul className="mt-2 divide-y divide-border-subtle border-t border-border-subtle text-sm">
          {diff.added.map(({ line }) => <li className="py-2" key={`a-${line.id}`}>Ajouté : {line.label}</li>)}
          {diff.removed.map(({ line }) => <li className="py-2" key={`r-${line.id}`}>Retiré : {line.label}</li>)}
          {diff.changed.map(({ before, after }) => (
            <li className="py-2" key={`c-${after.id}`}>Modifié : {before.label === after.label ? after.label : `${before.label} → ${after.label}`}</li>
          ))}
        </ul>}
      </RegisterCard>
      <StickyActionBar label="Publication du gabarit" status={<>
        <p>
          Version publiée : {published.version}{published.publishedAt ? "" : " (livrée avec l’application)"}.{" "}{draftState}
        </p>
        {!validation.success && <p className="mt-1 flex items-center gap-2 text-foreground">
          <StateSign kind="proposed" /><span>{validation.error.issues[0]?.message}</span>
        </p>}
        {error && <p role="alert" className="mt-1 flex items-center gap-2 text-danger">
          <StateSign kind="blocking" /><span>{error}</span>
        </p>}
      </>}>
        {revision > 0 && (
          <Button type="button" variant="outline" onClick={discard} disabled={pending}>Abandonner le brouillon</Button>
        )}
        <Button type="button" variant="outline" onClick={save} disabled={pending || !dirty || !validation.success}>Enregistrer le brouillon</Button>
        <Button type="button" onClick={publish} disabled={pending || dirty || revision === 0}>
          Publier la version {published.version + 1}
        </Button>
      </StickyActionBar>
    </div>
  );
}
