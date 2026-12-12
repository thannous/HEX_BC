import { isSamePlanIdentity, readIndexedPlanFilename, type PlanIdentity } from "@/lib/takeoff/plan-revision-identity";
import type { IntakeCoverHint, IntakePlanRevisionProof } from "./intake";
import type { PlanExportOrigin } from "./plan-export-origin";
import type { RevisionContribution } from "./intake-revision-contribution";

export type IntakePlanRevisionNotice = {
  kind: "new_revision" | "probable_reexport" | "dalux_version";
  previousDocumentId: string;
  previousCopies?: { documentId: string; name: string; revision: string; version?: string }[];
  previousName: string;
  previousRevision: string;
  currentRevision: string;
  inferredFromName?: true;
  dalux?: { previousVersion?: string; currentVersion?: string };
};

export type IntakePlanRevisionImpact = {
  itemId: string;
  label: string;
  answerId: string;
  jobId: string;
  documentId: string;
  revision: string;
  page: number;
  planFileId?: string;
  contributions?: RevisionContribution[];
};

export function formatIntakePlanRevisionNotice(notice: IntakePlanRevisionNotice) {
  if (notice.kind === "dalux_version") return `Version Dalux ${notice.currentRevision} au dépôt · « ${notice.previousName} » est en version ${notice.previousRevision}.`;
  const filename = notice.inferredFromName ? " · d’après le nom du fichier" : "";
  return notice.kind === "new_revision"
    ? `Indice ${notice.currentRevision} au dépôt · « ${notice.previousName} » est à l’indice ${notice.previousRevision}${filename}`
    : `Même plan et même indice que « ${notice.previousName} » · réexport probable${filename}. Vérifiez avant de chiffrer.`;
}

type PlanDocument = { id: string; created_at: string; file_name: string; document_kind: string; upload_status: string;
  storage_path: string | null; deletion_token: string | null; drive_file_id: string | null; content_sha256?: string | null;
  extracted_metadata: { coverHint?: IntakeCoverHint; planRevisionProof?: IntakePlanRevisionProof; planOrigin?: PlanExportOrigin } };

/** Punctuation around an otherwise identical drawing number varies between names and cartouches. */
export const intakeDrawingNumber = (number: string) => number.toLowerCase().trim().replace(/[\s._/-]+/g, "-")
  .replace(/^([a-z]{1,14})-([0-9]+[a-z]?)$/, "$1$2");

export function isIntakePlanCandidate(document: PlanDocument) {
  // A schedule can be exported under the drawing number. A title alone may
  // disqualify a filename match, never a classified plan or its own cartouche.
  const { coverHint, planRevisionProof } = document.extracted_metadata;
  if (document.document_kind === "a_classer" && coverHint && coverHint !== "plans"
    && planRevisionProof?.source !== "title_block") return false;
  return document.upload_status === "uploaded" && Boolean(document.storage_path) && !document.deletion_token && !document.drive_file_id
    && /\.pdf$/i.test(document.file_name.trim()) && ["plans", "a_classer"].includes(document.document_kind);
}

const scopeFields = ["building", "level", "discipline"] as const;
function exactScope(left: PlanIdentity, right: PlanIdentity) {
  return scopeFields.some((key) => left[key]) && scopeFields.every((key) => left[key] === right[key]);
}

function comparableScope(left: PlanIdentity, right: PlanIdentity) {
  return scopeFields.some((key) => left[key] && right[key]) || !scopeFields.some((key) => left[key]) || !scopeFields.some((key) => right[key]);
}

function distinctDeliveryFolders(a: PlanDocument, b: PlanDocument) {
  const left = a.extracted_metadata.planOrigin, right = b.extracted_metadata.planOrigin;
  if (!left || !right || !(left.distinctByFolder || right.distinctByFolder)) return false;
  const folder = (p: string) => p.slice(0, p.lastIndexOf("/") + 1).normalize("NFC").toLowerCase();
  return folder(left.relativePath) !== folder(right.relativePath);
}

function readsIndexFromTitleBlock(document: PlanDocument) {
  const proof = document.extracted_metadata.planRevisionProof;
  return proof?.source === "title_block" && proof.indexSource !== "filename";
}

/** Match revision-only deliveries (including scans) using the exported folder and sheet identity. */
function addDaluxComparisons(documents: readonly PlanDocument[], notices: Map<string, IntakePlanRevisionNotice>, copies: Map<string, Map<string,string>>) {
  const history = new Map<string, { doc: PlanDocument; index?: string; version?: string }[]>();
  for (const doc of documents) {
    const origin = doc.extracted_metadata.planOrigin;
    if (!isIntakePlanCandidate(doc) || !origin?.source.startsWith("dalux_")) continue;
    const proof = doc.extracted_metadata.planRevisionProof?.identity;
    const number = origin.sheetNumber && intakeDrawingNumber(origin.sheetNumber);
    if (number && proof?.number && number !== intakeDrawingNumber(proof.number)) continue;
    if (origin.declaredRevision && proof?.revision && origin.declaredRevision.toUpperCase() !== proof.revision.toUpperCase()) continue;
    const path = origin.relativePath.normalize("NFC").toLowerCase();
    const key = number ? JSON.stringify([path.slice(0, path.lastIndexOf("/") + 1), number]) : JSON.stringify([path]);
    const index = proof?.revision ?? origin.declaredRevision, version = origin.daluxVersion;
    const entries = history.get(key) ?? [];
    const previous = entries.at(-1);
    entries.push({ doc, index, version });
    history.set(key, entries);
    const oldProof = previous?.doc.extracted_metadata.planRevisionProof?.identity;
    if (!previous || (oldProof?.number && proof?.number && intakeDrawingNumber(oldProof.number) !== intakeDrawingNumber(proof.number))
        || (oldProof && proof && contradictsScope(oldProof, proof))
        || (doc.content_sha256 && doc.content_sha256 === previous.doc.content_sha256)) continue;
    const dalux = { previousVersion: previous.version, currentVersion: version };
    const knownScopes = entries.flatMap(entry => entry.doc.extracted_metadata.planRevisionProof?.identity ?? []);
    const ambiguousScope = conflictsOnKnownScope(knownScopes) || disjointPlanScopes(knownScopes);
    const existing = notices.get(doc.id);
    const indices = !!index && !!previous.index;
    if (existing) {
      if (existing.previousDocumentId === previous.doc.id) existing.dalux = dalux;
      // The title-block history already arbitrated buildings, levels and ambiguous re-exports.
      continue;
    } else {
      if(proof?.number && proof.revision && oldProof?.number && oldProof.revision)continue;
      if(ambiguousScope && !(proof && oldProof && exactScope(proof,oldProof))) continue;
      if (!indices && !(version && previous.version && version !== previous.version)) continue;
      notices.set(doc.id, { kind: indices ? index === previous.index ? "probable_reexport" : "new_revision" : "dalux_version",
        previousDocumentId: previous.doc.id, previousName: previous.doc.file_name,
        currentRevision: indices ? index! : version!, previousRevision: indices ? previous.index! : previous.version!, dalux });
    }
    const earlier = copies.get(doc.id) ?? new Map<string,string>();
    for(const entry of entries.slice(0,-1).reverse()){
      const identity=entry.doc.extracted_metadata.planRevisionProof?.identity;
      if ((ambiguousScope && !(identity && proof && exactScope(identity,proof))) || (doc.content_sha256 && doc.content_sha256===entry.doc.content_sha256) ||
          (identity && proof && (contradictsScope(identity,proof) || (identity.number && proof.number && intakeDrawingNumber(identity.number)!==intakeDrawingNumber(proof.number)))))continue;
      if(index && entry.index ? index!==entry.index : version && entry.version && version!==entry.version)
        earlier.set(entry.doc.id,entry.index ?? "version " + entry.version);
    }
    if(earlier.size)copies.set(doc.id,earlier);
  }
}

function contradictsScope(left: PlanIdentity, right: PlanIdentity) {
  return scopeFields.some((key) => left[key] && right[key] && left[key] !== right[key]);
}

function conflictsOnKnownScope(identities: PlanIdentity[]) {
  return scopeFields.some((key) => new Set(identities.map((identity) => identity[key]).filter(Boolean)).size > 1);
}

function disjointPlanScopes(identities: PlanIdentity[]) {
  const combinations = new Set(identities.map((identity) => scopeFields.reduce((mask, key, index) => mask | (identity[key] ? 1 << index : 0), 0)));
  combinations.delete(0);
  return [...combinations].some((left) => [...combinations].some((right) => (left & right) === 0));
}

/** Compare only earlier, locally deposited PDF versions that are active in the same dossier. */
export function intakePlanRevisionHistory(documents: readonly PlanDocument[]) {
  const notices = new Map<string, IntakePlanRevisionNotice>();
  type IndexedPlan = PlanIdentity & { number: string; revision: string };
  const byNumber = new Map<string, Array<{ document: PlanDocument; identity: IndexedPlan; confirmed: boolean }>>();
  const ordered = [...documents].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  for (const document of ordered) {
    if (!isIntakePlanCandidate(document)) continue;
    const proof = document.extracted_metadata.planRevisionProof;
    const confirmed = document.document_kind === "plans" || proof?.source === "title_block";
    const plan = proof === undefined ? readIndexedPlanFilename(document.file_name) : proof?.identity;
    if (!plan?.number || !plan.revision) continue;
    const number = intakeDrawingNumber(plan.number);
    const identity = { ...plan, number, revision: plan.revision };
    const earlier = byNumber.get(number) ?? [];
    const source = (piece: PlanDocument, plan_identity: PlanIdentity) => ({ document_id: piece.id, document_name: piece.file_name,
      logical_document_id: null, content_hash: piece.content_sha256 ?? null, plan_identity });
    const current = source(document, identity);
    const compatible = earlier.filter((entry) => !distinctDeliveryFolders(document, entry.document)
      && comparableScope(identity, entry.identity) && isSamePlanIdentity(current, source(entry.document, entry.identity)));
    earlier.push({ document, identity, confirmed });
    byNumber.set(number, earlier);
    const comparable = confirmed ? compatible : compatible.filter((entry) => entry.confirmed);
    const exact = comparable.filter((entry) => exactScope(identity, entry.identity));
    const scopes = compatible.map((entry) => entry.identity);
    if (conflictsOnKnownScope(scopes) || (!exact.length && disjointPlanScopes(scopes))) continue;
    const sameScope = exact.length ? exact : comparable;
    const verified = sameScope.filter((entry) => readsIndexFromTitleBlock(entry.document));
    const candidates = verified.length ? verified : sameScope;
    // If an older index is deposited again, compare it to its own earlier copy.
    const namedReexport = confirmed && !readsIndexFromTitleBlock(document) ? sameScope.findLast((entry) =>
      entry.confirmed && entry.identity.revision === plan.revision) : undefined;
    const previous = namedReexport ?? candidates.findLast((entry) => entry.identity.revision === plan.revision) ?? candidates.at(-1);
    if (previous?.identity.revision) {
      const previousHash = previous.document.content_sha256;
      const currentHash = document.content_sha256;
      const comparableBytes = previousHash && currentHash;
      const indexChanged = previous.identity.revision !== plan.revision;
      if ((indexChanged || comparableBytes) && (!comparableBytes || previousHash !== currentHash)) {
        const fromName = !readsIndexFromTitleBlock(document) || !readsIndexFromTitleBlock(previous.document);
        notices.set(document.id, { kind: indexChanged ? "new_revision" : "probable_reexport",
          previousDocumentId: previous.document.id, previousName: previous.document.file_name,
          previousRevision: previous.identity.revision, currentRevision: plan.revision,
          ...(fromName && { inferredFromName: true }) });
      }
    }
  }
  // Start with the deposited sheet's scope. An unambiguous older copy can confirm a missing scope field. Ambiguous
  // copies add neither evidence nor scope, but do not prevent an older sheet from matching what we already know.
  const earlierCopies = new Map<string, Map<string, string>>();
  for (const sheets of byNumber.values()) {
    if (!sheets.some(({ document }) => notices.get(document.id)?.kind === "new_revision")) continue;
    const unambiguousScopes = new Map<string, boolean>();
    const isUnambiguous = (identity: IndexedPlan, document: PlanDocument) => {
      const key = JSON.stringify([document.extracted_metadata.planOrigin?.relativePath, document.extracted_metadata.planOrigin?.distinctByFolder,
        ...scopeFields.map((field) => identity[field])]);
      const cached = unambiguousScopes.get(key);
      if (cached !== undefined) return cached;
      const plausible = sheets.filter(other => !distinctDeliveryFolders(document, other.document)).map(other => other.identity)
        .filter(other => comparableScope(identity, other) && !contradictsScope(identity, other));
      const hasKnownScope = scopeFields.some((field) => identity[field]);
      const unambiguous = !conflictsOnKnownScope(plausible) && (hasKnownScope || !disjointPlanScopes(plausible));
      unambiguousScopes.set(key, unambiguous);
      return unambiguous;
    };
    for (const [index, current] of sheets.entries()) {
      if (notices.get(current.document.id)?.kind !== "new_revision" || !isUnambiguous(current.identity, current.document)) continue;
      const copies = new Map<string, string>();
      const verifiedScope = { ...current.identity };
      for (let olderIndex = index - 1; olderIndex >= 0; olderIndex--) {
        const older = sheets[olderIndex];
        if (distinctDeliveryFolders(current.document, older.document) || older.identity.revision === current.identity.revision || (!older.confirmed && !current.confirmed)
          || !comparableScope(verifiedScope, older.identity) || contradictsScope(verifiedScope, older.identity)
          || !isUnambiguous(older.identity, current.document)) continue;
        if (older.confirmed) for (const field of scopeFields) verifiedScope[field] ??= older.identity[field];
        copies.set(older.document.id, older.identity.revision);
      }
      if (copies.size > 0) earlierCopies.set(current.document.id, copies);
    }
  }
  addDaluxComparisons(ordered, notices, earlierCopies);
  return { notices, earlierCopies };
}
