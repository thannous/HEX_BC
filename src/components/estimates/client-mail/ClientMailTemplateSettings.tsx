"use client";

import { useCallback, useEffect, useState } from "react";

import {
  readClientMailTemplatesAction,
  resetCompanyClientMailTemplatesAction,
  resetPersonalClientMailTemplatesAction,
  saveCompanyClientMailTemplatesAction,
  savePersonalClientMailTemplatesAction,
} from "@/app/dashboard/_actions/client-mail";
import { PageSection } from "@/components/layout/page-section";
import { Button } from "@/components/ui/button";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";
import {
  CLIENT_MAIL_SETTINGS_ANCHOR,
  CLIENT_MAIL_TEMPLATE_KEYS,
  clientMailTemplateKey,
  resolveClientMailTexts,
  type ClientMailTemplates,
} from "@/lib/client-mail/contracts";
import { CLIENT_MAIL_DOCUMENT_TYPES } from "@/lib/client-mail/template";

import { ClientMailTemplateEditor, type ClientMailEditorValues } from "./ClientMailTemplateEditor";

/**
 * The client mail templates (TI-859): the member's own in « Mon profil », the company's in the administration. Each
 * text follows the member's, else the company's, else the standard. A read error is said, never replaced by the
 * standard texts.
 */

/** Where the migration is not applied yet, no template exists and none can be saved. */
const NOT_INSTALLED = "Les modèles ne sont pas encore disponibles sur cette installation : les textes standard s’appliquent.";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; templates: ClientMailTemplates };

function useTemplates() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    readClientMailTemplatesAction().then(
      (result) => {
        if (current) setLoad(result.ok ? { status: "ready", templates: result.value } : { status: "error", message: result.message });
      },
      () => {
        if (current) setLoad({ status: "error", message: "Les modèles de mail n’ont pas pu être lus." });
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);
  const update = useCallback((change: Partial<ClientMailTemplates>) => {
    setLoad((current) => (current.status === "ready" ? { status: "ready", templates: { ...current.templates, ...change } } : current));
  }, []);
  return { load, retry, update };
}

function LoadState({ load, retry }: Readonly<{ load: Exclude<Load, { status: "ready" }>; retry: () => void }>) {
  if (load.status === "loading") return <p role="status" className="text-sm text-muted-foreground">Lecture des modèles…</p>;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert" className="font-medium text-danger">{load.message}</p>
      <Button type="button" variant="outline" size="sm" onClick={retry}>Réessayer</Button>
    </div>
  );
}

/** The texts in force at a level, for both document types and the signature. */
function editorValues(templates: Pick<ClientMailTemplates, "personal" | "company">, level: "member" | "company"): ClientMailEditorValues {
  const values = {} as ClientMailEditorValues;
  for (const type of CLIENT_MAIL_DOCUMENT_TYPES) {
    const resolved = resolveClientMailTexts(type, templates, { level });
    values[clientMailTemplateKey(type, "subject")] = resolved.subject.text;
    values[clientMailTemplateKey(type, "body")] = resolved.body.text;
    values.signature = resolved.signature.text;
  }
  return values;
}

/** « Mon profil »: the member's own templates and signature. */
export function ClientMailTemplateSettings() {
  const { load, retry, update } = useTemplates();
  return (
    <PageSection
      id={CLIENT_MAIL_SETTINGS_ANCHOR}
      title="Mail client des devis"
      description="Vos textes pour accompagner un préchiffrage ou un devis. Vous seul les voyez."
      className="scroll-mt-20"
    >
      {/* The section arrives after the page's own loading state: the address that names it is followed here. */}
      <RevealOnHash targetId={CLIENT_MAIL_SETTINGS_ANCHOR} />
      {load.status !== "ready" ? <LoadState load={load} retry={retry} /> : (
          <ClientMailTemplateEditor
            withSignature
            initial={editorValues(load.templates, "member")}
            inherited={editorValues({ personal: null, company: load.templates.company }, "member")}
            inheritedLabel={(key) => (key !== "signature" && load.templates.company?.[key] ? "De l’entreprise" : "Standard")}
            unavailable={load.templates.available ? null : NOT_INSTALLED}
            canReset={load.templates.personal !== null}
            resetLabel="Revenir aux modèles de l’entreprise"
            onSave={async (record) => {
              const result = await savePersonalClientMailTemplatesAction(load.templates.tenant_id, record);
              if (result.ok) update({ personal: result.value.personal });
              return result.ok ? { ok: true } : result;
            }}
            onReset={async () => {
              const result = await resetPersonalClientMailTemplatesAction(load.templates.tenant_id);
              if (!result.ok) return result;
              update({ personal: null });
              return { ok: true, values: editorValues({ personal: null, company: load.templates.company }, "member") };
            }}
          />
      )}
    </PageSection>
  );
}

/** The administration: the company's templates, for the members who wrote none. */
export function CompanyClientMailTemplateSettings() {
  const { load, retry, update } = useTemplates();
  if (load.status !== "ready") return <LoadState load={load} retry={retry} />;
  const standard = editorValues({ personal: null, company: null }, "company");
  return (
    <ClientMailTemplateEditor
      withSignature={false}
      initial={editorValues(load.templates, "company")}
      inherited={standard}
      inheritedLabel={() => "Standard"}
      unavailable={load.templates.available ? null : NOT_INSTALLED}
      canReset={load.templates.company !== null}
      resetLabel="Rétablir les textes standard"
      onSave={async (record) => {
        const result = await saveCompanyClientMailTemplatesAction(
          load.templates.tenant_id,
          Object.fromEntries(CLIENT_MAIL_TEMPLATE_KEYS.map((key) => [key, record[key]])),
        );
        if (result.ok) update({ company: result.value.company });
        return result.ok ? { ok: true } : result;
      }}
      onReset={async () => {
        const result = await resetCompanyClientMailTemplatesAction(load.templates.tenant_id);
        if (!result.ok) return result;
        update({ company: null });
        return { ok: true, values: standard };
      }}
    />
  );
}
