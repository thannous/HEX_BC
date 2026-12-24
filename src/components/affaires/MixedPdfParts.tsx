"use client";

import { useState } from "react";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { reclassifyAffaireDocument } from "@/app/dashboard/affaires/_actions/intake";
import {
  affaireIntakeFileUrl,
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  type AffaireIntakeDocumentKind,
} from "@/lib/affaires/intake";
import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import { downloadBlob } from "@/lib/browser-download";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { inspectPlanPage, openPlanPdf } from "@/lib/takeoff/plan-pdf-client";
import { accepted } from "@/lib/http/action-refusal";
import type { SourcePdf } from "./PlanSheetAssembly";

type Part = { file: File; category: AffaireIntakeDocumentKind; id?: string; classified?: boolean };
export function MixedPdfParts({
  documents,
  projectId,
  canManage,
}: {
  documents: SourcePdf[];
  projectId: string;
  canManage: boolean;
}) {
  const { text } = useUiLanguage();
  const [id, setId] = useState(documents[0].documentId),
    [categories, setCategories] = useState<AffaireIntakeDocumentKind[]>([]);
  const [data, setData] = useState<{ bytes: Uint8Array<ArrayBuffer>; hash: string } | null>(null),
    [parts, setParts] = useState<Part[]>([]);
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const name = documents.find((d) => d.documentId === id)?.fileName.replace(/\.pdf$/i, "") ?? "Document";
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (e) {
      setMessage(userErrorMessage(e, "Opération impossible."));
    } finally {
      setBusy(false);
    }
  }
  async function read() {
    const reader = await openPlanPdf(affaireIntakeFileUrl(projectId, id, "preview"));
    try {
      const doc = await reader.promise;
      if (doc.numPages < 2 || doc.numPages > 1000) throw new Error("Choisissez un PDF de 2 à 1 000 pages.");
      const kinds: AffaireIntakeDocumentKind[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p),
          info = await inspectPlanPage(page, reader);
        page.cleanup();
        kinds.push(
          info.kind === "plan"
            ? "plans"
            : info.kind !== "écrit"
              ? "a_classer"
              : /\bDPGF\b/i.test(info.words)
                ? "dpgf"
                : /\b(?:BPU|DQE)\b/i.test(info.words)
                  ? "bpu_dqe"
                  : /\bCCTP\b/i.test(info.words)
                    ? "cctp"
                    : "annexes",
        );
      }
      const bytes = new Uint8Array(await doc.getData()),
        hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) =>
          v.toString(16).padStart(2, "0"),
        ).join("");
      setData({ bytes, hash });
      setCategories(kinds);
      setParts([]);
    } finally {
      await reader.destroy();
    }
  }
  async function split() {
    if (!data) return;
    const { splitDossierPdf } = await import("@/lib/affaires/pdf-parts");
    const results = await splitDossierPdf(data.bytes, id, data.hash, categories);
    setParts(
      results.map(({ bytes, category, pages }) => ({
        category,
        file: new File(
          [bytes as Uint8Array<ArrayBuffer>],
          name + "-" + category + "-p" + pages[0] + "-" + pages.at(-1) + ".pdf",
          { type: "application/pdf" },
        ),
      })),
    );
  }
  async function save() {
    const progress = parts.map((p) => ({ ...p }));
    for (const part of progress) {
      if (!part.id) {
        const added = await addFileToDossier(projectId, part.file);
        if (!added.ok) throw new Error(added.message);
        part.id = added.documentId;
        setParts([...progress]);
      }
      if (!part.classified && part.category !== "a_classer") {
        accepted(await reclassifyAffaireDocument({ projectId, documentId: part.id, category: part.category }));
      }
      part.classified = true;
      setParts([...progress]);
    }
    setMessage("Pièces ajoutées au dossier. Le PDF d’origine reste disponible.");
  }
  return (
    <section className="space-y-4">
      <label>
        Document à séparer
        <NativeSelect
          value={id}
          disabled={busy}
          onChange={(e) => {
            setId(e.target.value);
            setData(null);
            setParts([]);
            setCategories([]);
            setMessage("");
          }}
        >
          {documents.map((d) => (
            <option key={d.documentId} value={d.documentId}>
              {d.fileName}
            </option>
          ))}
        </NativeSelect>
      </label>
      <Button size="sm" disabled={busy} onClick={() => void run(read)}>
        Lire et proposer les pièces
      </Button>
      {data && (
        <>
          <p>Les pages voisines de même catégorie forment une pièce.</p>
          {categories.map((category, i) => (
            <label className="block" key={i}>
              Page {i + 1}
              <NativeSelect
                size="sm"
                value={category}
                disabled={busy || parts.some((p) => !!p.id)}
                onChange={(e) => {
                  setParts([]);
                  setCategories(
                    categories.map((c, j) => (i === j ? (e.target.value as AffaireIntakeDocumentKind) : c)),
                  );
                }}
              >
                {Object.entries(AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {text(label)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ))}
          <Button size="sm" disabled={busy || parts.some((p) => !!p.id)} onClick={() => void run(split)}>
            Séparer le document
          </Button>
        </>
      )}
      {parts.length > 0 && (
        <>
          <ul>
            {parts.map((part) => (
              <li key={part.file.name}>
                <Button variant="link" onClick={() => downloadBlob(part.file, part.file.name)}>
                  {part.file.name}
                </Button>
                {part.id ? " · au dossier" : ""}
              </li>
            ))}
          </ul>
          {canManage && (
            <Button
              size="sm"
              disabled={busy || parts.every((p) => p.classified)}
              onClick={() => void run(save)}
            >
              Ajouter les pièces au dossier
            </Button>
          )}
        </>
      )}
      <Disclosure label="Reconstituer un PDF séparé">
        <label>
          Sélectionner toutes les pièces PDF
          <Input
            type="file"
            multiple
            accept=".pdf"
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (!files.length) return;
              void run(async () => {
                const { reassembleDossierPdf } = await import("@/lib/affaires/pdf-parts");
                const bytes = await reassembleDossierPdf(
                  await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer()))),
                  async (originalId) => {
                    if (!documents.some((d) => d.documentId === originalId)) return null;
                    const response = await fetch(affaireIntakeFileUrl(projectId, originalId, "preview"), {
                      cache: "no-store",
                    });
                    if (!response.ok) throw Error("L’original du dossier est indisponible.");
                    return new Uint8Array(await response.arrayBuffer());
                  },
                );
                downloadBlob(
                  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }),
                  "Document-reconstitue.pdf",
                );
              });
            }}
          />
        </label>
      </Disclosure>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
