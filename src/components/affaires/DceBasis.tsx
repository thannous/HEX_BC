import { useRef, useState } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import type { Triage } from "@/lib/affaires/dce-client";
import { verifyBase, type Position } from "@/lib/affaires/dce-basis";
import { splitBasis, withBasis } from "@/lib/estimates/offer-basis";
import { OFFER_LIMITS_MAX_LENGTH } from "@/lib/estimates/provisional-quantity";

type Preview = {
  token: string;
  revision: number;
  names: string[];
  previous: string[];
  text: string;
  same: boolean;
};

export function DceBasis({
  project,
  version,
  positions,
  selection,
  basis,
  onBusy,
}: {
  project: string;
  version: { id: string; number: number };
  positions: Position[];
  selection: Triage;
  basis: { name: string; key: string }[];
  onBusy: (busy: boolean) => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function run() {
    if (pending.current) return;
    pending.current = true;
    onBusy(true);
    setError("");
    setMessage("");
    try {
      if (!preview) {
        const names = await Promise.all(
          basis.map(async ({ name, key }) => {
            if (!name) throw new Error("Nom de fichier illisible. Vérifiez les exemplaires à citer.");
            // A compact content marker distinguishes revisions with the same filename.
            const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
            const marker = Array.from(new Uint8Array(hash, 0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
            return name + " · réf. " + marker;
          }),
        );
        await verifyBase(project, positions, selection);
        const { fetchEstimateEditorData } = await import("@/lib/estimates/editor-read-client");
        const { version: v } = await fetchEstimateEditorData(version.id);
        if (v.project_id !== project || v.version_number !== version.number || v.status !== "draft")
          throw new Error("Cette version n’est plus disponible en brouillon.");
        const { references, limits } = splitBasis(v.exclusions);
        const text = withBasis(names, limits);
        if (text.length > OFFER_LIMITS_MAX_LENGTH)
          throw new Error(
            "La liste et les précisions dépassent 5 000 caractères. Réduisez la base. Rien n’a été tronqué.",
          );
        setPreview({
          names,
          token: v.updated_at,
          revision: v.content_revision,
          previous: references,
          text,
          same: JSON.stringify(references) === JSON.stringify(names),
        });
        return;
      }
      const { ensureTakeoffApplyDraftLock } = await import("@/lib/takeoff/apply-draft-lock");
      const { releaseEstimateDraftLock } = await import("@/lib/estimates/client-locks");
      const { saveEstimateVersion } = await import("@/lib/estimates/version-settings-client");
      const { hasEstimateEditorMutationSession } = await import("@/lib/estimates/editor-mutations");
      const assertAvailable = () => {
        if (hasEstimateEditorMutationSession(version.id))
          throw new Error("Fermez l’éditeur du devis avant de valider les références.");
      };
      assertAvailable();
      const lock = await ensureTakeoffApplyDraftLock(version.id);
      if (!lock.acquired) throw new Error(lock.errorMessage ?? "Devis en cours de modification.");
      try {
        await verifyBase(project, positions, selection);
        assertAvailable();
        const { version: saved } = await saveEstimateVersion(
          version.id,
          { exclusions: preview.text || null },
          preview.token,
          preview.revision,
        );
        if ((saved.exclusions ?? "") !== preview.text.trim())
          throw new Error("Enregistrement à vérifier. Rouvrez les références.");
        setPreview(undefined);
        setMessage("Références enregistrées dans le devis V" + version.number + ". Le PDF devra être régénéré.");
      } finally {
        if (lock.shouldRelease) await releaseEstimateDraftLock(version.id).catch(() => {});
      }
    } catch (e) {
      setPreview(undefined);
      setError(e instanceof Error ? e.message : "Références indisponibles. Rouvrez le devis.");
    } finally {
      pending.current = false;
      onBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {!preview && (
        <Button type="button" variant="outline" size="sm" onClick={run}>
          Références du devis V{version.number}
        </Button>
      )}
      {preview && (
        <section aria-label="Références du devis" className="space-y-4 rounded-card border border-border p-4">
          <h3 className="font-semibold">Documents de référence du chiffrage · V{version.number}</h3>
          {preview.previous.length > 0 && !preview.same && (
            <Disclosure label="Références qui seront remplacées" count={preview.previous.length}>
              <ul className="max-h-36 overflow-auto">
                {preview.previous.map((name, i) => (
                  <li key={i} className="wrap-anywhere">
                    {name}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          {preview.names.length > 0 ? (
            <ul className="max-h-64 list-disc overflow-auto pl-4">
              {preview.names.map((name) => (
                <li key={name} className="wrap-anywhere">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <p>Aucune pièce validée dans la base du chiffrage.</p>
          )}
          <p className="text-muted-foreground">
            {preview.same
              ? "La liste correspond au devis."
              : "Le client verra les noms et les repères de version. Vérifiez les indices et les dates. Les précisions existantes seront conservées."}
          </p>
          <div className="flex flex-wrap gap-2">
            {!preview.same && (
              <Button type="button" onClick={run}>
                {preview.names.length
                  ? "Valider la base dans le devis V" + version.number
                  : "Retirer les références du devis V" + version.number}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => setPreview(undefined)}>
              {preview.same ? "Fermer" : "Annuler"}
            </Button>
          </div>
        </section>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-success">
          {message}
        </p>
      )}
    </div>
  );
}
