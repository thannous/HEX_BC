"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { FileText, Check, RotateCcw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { prepareCompanyTerms } from "./actions";
import type { TermsSettings } from "./settings";

const Preview = dynamic(() => import("@/components/affaires/IntakePdfPreview").then(m => m.IntakePdfPreview), {
  ssr: false, loading: () => <p role="status">Chargement du PDF…</p>,
});

function TermsPreview({ pdf }: { pdf: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const bytes = Uint8Array.from(atob(pdf), char => char.charCodeAt(0));
    const src = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [pdf]);
  if (!url) return null;
  return <section aria-label="Aperçu A4" className="min-w-0">
    <div className="mb-4 flex items-center justify-between gap-4">
      <h2 className="font-semibold">Aperçu A4</h2>
      <a href={url} target="_blank" rel="noopener" className="text-sm text-primary underline">Ouvrir le PDF</a>
    </div>
    <div className="flex h-[min(75vh,850px)] flex-col overflow-hidden rounded-card border border-border">
      <Preview name="Conditions générales de vente" url={url} />
    </div>
  </section>;
}

export function TermsEditor({ tenantId, admin, settings }: {
  tenantId: string; admin: boolean; settings: TermsSettings;
}) {
  const [current, setCurrent] = useState(settings.current);
  const [body, setBody] = useState(current?.body ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<"preview" | "activate" | null>(null);
  const [pdf, setPdf] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const changed = body.trim().replace(/\r\n?/g, "\n") !== (current?.body ?? "").trim().replace(/\r\n?/g, "\n");
  const editable = admin && (changed || !current?.is_active);
  const ready = !!body.trim() && !pending;
  const next = (current?.version ?? 0) + 1;
  const policy = settings.templateA ? "required" : current?.policy ?? "optional";

  function edit(value: string) {
    setBody(value);
    setConfirmed(false);
    setSaved(false);
    setError("");
    setPdf("");
  }

  async function submit(action: "preview" | "activate") {
    if (!ready) return;
    setPending(action);
    setError("");
    setSaved(false);
    try {
      const result = await prepareCompanyTerms({
        tenantId, body, action, confirmed, revision: current?.updated_at ?? null,
      });
      if (result.error) setError(result.error);
      else if (result.pdf) setPdf(result.pdf);
      else if (result.saved) {
        setCurrent(result.saved);
        edit(result.saved.body);
        setSaved(true);
      }
    } catch {
      setError("La demande a échoué. Vérifiez votre connexion et rechargez la page avant de réessayer.");
    } finally {
      setPending(null);
    }
  }

  if (!admin && !current) return <Alert>Aucune version active pour cette entreprise.</Alert>;
  return <div className={pdf ? "grid items-start gap-6 xl:grid-cols-2" : "max-w-4xl"}>
    <section className="min-w-0 space-y-4 rounded-card border border-border bg-surface p-card shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-semibold">{current?.is_active
          ? "Version " + current.version + " active depuis le " +
              new Date(current.legal_reviewed_at).toLocaleDateString("fr-FR", { timeZone: "UTC" })
          : "Aucune version active"}</h2>
        <Button variant="outline" onClick={() => submit("preview")} disabled={!ready}
          loading={pending === "preview"} leftIcon={<FileText aria-hidden="true" />}>
          Aperçu A4
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {policy === "required" ? "Les CGV actives sont jointes automatiquement à tous les nouveaux devis."
          : policy === "default" ? "Les CGV sont proposées par défaut à la préparation du PDF."
          : "Vous pouvez joindre les CGV actives au moment de préparer le PDF."}
        {settings.templateA && " Les préchiffrages sont exclus."} Les devis déjà émis restent inchangés.
      </p>
      <div className="grid gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor="terms-body" className="text-sm font-medium">Texte des CGV</label>
          {admin && changed && <Button variant="ghost" size="sm" disabled={!!pending}
            onClick={() => edit(current?.body ?? "")} leftIcon={<RotateCcw aria-hidden="true" />}>
            Annuler les modifications
          </Button>}
        </div>
        <Textarea id="terms-body" value={body} readOnly={!admin || !!pending} maxLength={12000}
          className="h-[clamp(22rem,48vh,42rem)] resize-y [field-sizing:fixed] leading-relaxed"
          onChange={event => edit(event.currentTarget.value)} aria-describedby="terms-hint" />
        <p id="terms-hint" className="text-sm text-muted-foreground">
          {admin ? "Séparez les articles par une ligne vide. Pour un intertitre, écrivez « 1. TITRE - Texte »."
            : "Seuls les administrateurs de votre entreprise peuvent modifier les CGV."}
        </p>
      </div>
      {editable && <div className="grid gap-4 border-t border-border pt-4">
        <label className="flex items-start gap-4 text-sm">
          <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={confirmed}
            disabled={!ready} onChange={event => setConfirmed(event.currentTarget.checked)} />
          Je confirme que mon entreprise a validé ce texte pour ses devis.
        </label>
        <Button className="justify-self-start" disabled={!ready || !confirmed} loading={pending === "activate"}
          leftIcon={<Check aria-hidden="true" />} onClick={() => submit("activate")}>
          Activer la version {next}
        </Button>
      </div>}
      {error && <Alert variant="danger">{error}</Alert>}
      {saved && <Alert variant="success">La version {current?.version} est active pour toute votre entreprise.</Alert>}
    </section>
    {pdf && <TermsPreview pdf={pdf} />}
  </div>;
}
