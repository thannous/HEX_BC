import Link from "next/link";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { readAffaireDossier } from "./useAffaireDossier";
import { complements, referenceChoices, type ReferenceChoice } from "@/lib/affaires/dce-offer-references";
import type { PresentedRow } from "./dce-presentation";
import { DceReferencePicker } from "./DceReferencePicker";
import { Button } from "@/components/ui/button";
import type { Triage } from "@/lib/affaires/dce-client";
import { endpoint } from "@/lib/affaires/dce-client";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { verifyBase, type Position } from "@/lib/affaires/dce-basis";
import { splitBasis, withBasis } from "@/lib/estimates/offer-basis";
import { userErrorMessage } from "@/lib/http/user-error-message";

type Preview = {
  token: string;
  revision: number;
  choices: ReferenceChoice[];
  previous: string[];
  limits: string;
  supplements: ReturnType<typeof complements>;
};

export function DceBasis({
  project,
  version,
  positions = [],
  selection = { decisions: [], lots: [], confirmed: [] },
  rows = [],
  principal = [],
  onBusy,
  openRef,
}: {
  project: string;
  version: { id: string; number: number };
  positions?: Position[];
  selection?: Triage;
  rows?: PresentedRow[];
  principal?: PresentedRow[];
  onBusy: (busy: boolean) => void;
  /** Given when another place offers the action: no button here, only what the choice opens and answers. */
  openRef?: Ref<{ open: () => void }>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);

  const [busy, setBusy] = useState(false);

  async function readSources() {
    await verifyBase(project, positions, selection);
    const { workspace } = await readAffaireDossier(project);
    return complements(workspace.documents, positions);
  }

  function original({ index, documentId }: ReferenceChoice) {
    if (documentId) return affaireIntakeFileUrl(project, documentId, "preview") + "?download=1";
    if (index === undefined) return;
    const target = positions[index];
    return endpoint(project) + "?id=" + target.id + "&index=" + target.index;
  }

  async function run(names?: string[]) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    setMessage("");
    try {
      if (!preview || !names) {
        const supplements = await readSources();
        const { fetchEstimateEditorData } = await import("@/lib/estimates/editor-read-client");
        const { version: v } = await fetchEstimateEditorData(version.id);
        if (v.project_id !== project || v.version_number !== version.number || v.status !== "draft")
          throw new Error("Cette version n'est plus disponible en brouillon.");
        const { references, limits } = splitBasis(v.exclusions);
        setPreview({
          choices: await referenceChoices(rows, principal, references, supplements),
          supplements,
          token: v.updated_at,
          revision: v.content_revision,
          previous: references,
          limits,
        });
        return;
      }
      const text = withBasis(names, preview.limits);
      const { ensureTakeoffApplyDraftLock } = await import("@/lib/takeoff/apply-draft-lock");
      const { releaseEstimateDraftLock } = await import("@/lib/estimates/client-locks");
      const { saveEstimateVersion } = await import("@/lib/estimates/version-settings-client");
      const { hasEstimateEditorMutationSession } = await import("@/lib/estimates/editor-mutations");
      const assertAvailable = () => {
        if (hasEstimateEditorMutationSession(version.id))
          throw new Error("Fermez l'éditeur du devis avant de valider les références.");
      };
      assertAvailable();
      const lock = await ensureTakeoffApplyDraftLock(version.id);
      if (!lock.acquired) throw new Error(lock.errorMessage ?? "Devis en cours de modification.");
      try {
        if (JSON.stringify(await readSources()) !== JSON.stringify(preview.supplements))
          throw new Error("Les pièces du dossier ont changé. Rouvrez les références.");
        assertAvailable();
        const { version: saved } = await saveEstimateVersion(
          version.id,
          { exclusions: text || null },
          preview.token,
          preview.revision,
        );
        if ((saved.exclusions ?? "") !== text.trim())
          throw new Error("Enregistrement à vérifier. Rouvrez les références.");
        setPreview(undefined);
        setMessage("Références enregistrées dans le devis V" + version.number + ". Le PDF devra être régénéré.");
      } finally {
        if (lock.shouldRelease) await releaseEstimateDraftLock(version.id).catch(() => {});
      }
    } catch (e) {
      setError(userErrorMessage(e, "Références indisponibles. Rouvrez le devis."));
    } finally {
      pending.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  useImperativeHandle(openRef, () => ({ open: () => void run() }));
  // Without its button it takes no room until it has something to say.
  if (openRef && !busy && !preview && !error && !message) return null;
  return (
    <div id="references-devis" className="scroll-mt-32 space-y-2">
      {openRef ? busy && !preview ? <p role="status" className="text-muted-foreground">Lecture des références du devis…</p> : null
        : <Button type="button" variant="outline" disabled={busy} onClick={() => run()}>
          Références du devis V{version.number}
        </Button>}
      {preview && (
        <DceReferencePicker
          initial={preview.choices}
          previous={preview.previous}
          version={version.number}
          url={original}
          busy={busy}
          error={error}
          save={run}
          close={() => {
            setPreview(undefined);
            setError("");
          }}
        />
      )}
      {!preview && error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-success">
          {message}{" "}
          <Link className="underline" prefetch={false} href={`/dashboard/estimates/${version.id}/print`}>
            Ouvrir l&apos;aperçu
          </Link>
        </p>
      )}
    </div>
  );
}
