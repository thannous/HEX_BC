import { readReference, type DocumentReference } from "@/lib/estimates/offer-basis";
import { UUID_PATTERN } from "@/lib/value-guards";
import type { DceFile } from "./dce";
import type { AffaireIntakeWorkspace } from "./intake-workspace-server";
import { contentKey, type Position } from "./dce-basis";
import type { DocumentHeading } from "./dce-heading";
import { revisionName } from "./dce-revision-name";

type Source = { index: number; file: DceFile; heading?: DocumentHeading };

export type ReferenceChoice = DocumentReference & {
  index?: number;
  documentId?: string;
  principal: boolean;
  checked: boolean;
  hint: string;
};

type Supplement = {
  documentId: string;
  name: string;
  identity: string;
  principal: boolean;
  heading?: DocumentHeading;
};

export function complements(documents: AffaireIntakeWorkspace["documents"], positions: Position[]): Supplement[] {
  const originals = new Set(positions.map((p) => p.id + ":" + p.index));
  return documents.flatMap((document) => {
    const { dce, planRevisionProof } = document.extractedMetadata;
    if (
      document.isBeingDeleted ||
      document.uploadStatus !== "uploaded" ||
      (dce && originals.has(dce.id + ":" + dce.index))
    )
      return [];
    return [
      {
        documentId: document.documentId,
        name: document.fileName.split(/[\\/]/).at(-1)!.normalize("NFC"),
        identity: "intake:" + document.documentId + ":" + (document.driveSource?.revision ?? ""),
        principal: document.documentPriority === "primary",
        heading:
          planRevisionProof?.source === "title_block" && planRevisionProof.indexSource !== "filename"
            ? {
                source: "Cartouche",
                revision: planRevisionProof.identity.revision ?? undefined,
              }
            : undefined,
      },
    ];
  });
}

async function candidate(source: Source | Supplement, principal: boolean): Promise<ReferenceChoice> {
  const { heading } = source;
  const name = "file" in source ? source.file.path.split("/").at(-1)!.normalize("NFC") : source.name;
  const identity = "file" in source ? contentKey(source.file) : source.identity;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const marker = Array.from(new Uint8Array(hash, 0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
  const named = revisionName(name, heading?.number);
  const conflict =
    named.conflict ||
    heading?.conflict ||
    (named.index && heading?.revision && named.index !== heading.revision.toUpperCase());
  return {
    ...("file" in source ? { index: source.index } : { documentId: source.documentId }),
    name,
    marker,
    principal,
    checked: false,
    revision: conflict ? "" : (heading?.revision ?? named.index ?? ""),
    date: conflict ? "" : (heading?.issueDate ?? ""),
    hint: conflict
      ? "Indices à vérifier dans l’original"
      : heading?.revision
        ? heading.source + (heading.datedIndex ? "" : " · date à vérifier")
        : named.index
          ? "Indice lu dans le nom, à vérifier"
          : "",
  };
}

// A renamed file, a homonym with new content or a removed file cannot
// silently replace a saved reference. Keep the saved order and corrections.
export async function referenceChoices(
  rows: Source[],
  principal: Source[],
  previous: string[],
  supplements: Supplement[] = [],
) {
  const main = new Set(principal.map((row) => row.index));
  const sources = [...principal, ...rows.filter((row) => !main.has(row.index))];
  const choices = await Promise.all([
    ...sources.map((row) => candidate(row, main.has(row.index))),
    ...supplements.map((row) => candidate(row, row.principal)),
  ]);
  const key = (entry: DocumentReference) => entry.marker + entry.name;
  const available = new Map<string, ReferenceChoice>();
  for (const entry of choices) {
    if (!available.has(key(entry))) available.set(key(entry), entry);
  }
  const saved = previous.map((line): ReferenceChoice => {
    const frozen = readReference(line);
    const entry = frozen ?? {
      name: line.slice(0, line.lastIndexOf(" · réf. ")),
      marker: line.slice(-12),
      revision: "",
      date: "",
    };
    const source = available.get(key(entry));
    available.delete(key(entry));
    return {
      ...entry,
      index: source?.index,
      documentId: source?.documentId,
      principal: source?.principal ?? false,
      checked: true,
      hint: !source
        ? "Référence enregistrée, original absent ou modifié"
        : frozen
          ? "Enregistrée dans le devis"
          : "Ancienne référence à compléter",
    };
  });
  return [...saved, ...available.values()];
}

// A print preview can target a different draft from the latest one.
// DceBasis checks project, number and draft state on read.
export function offerDraft(
  params: Pick<URLSearchParams, "get">,
  current?: { id: string; status: string; versionNumber: number } | null,
) {
  const id = params.get("references");
  if (!id) return current?.status === "draft" ? { id: current.id, number: current.versionNumber } : undefined;
  const number = Number(params.get("v"));
  if (UUID_PATTERN.test(id) && Number.isSafeInteger(number) && number > 0)
    return { id, number };
}
