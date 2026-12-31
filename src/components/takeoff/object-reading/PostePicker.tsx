"use client";

import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import useSWR, { useSWRConfig } from "swr";

import { fetchItemListSnapshot, type ItemListSnapshotItem } from "@/components/takeoff/AddManualPosteDialog";
import { createTracePickPoste } from "@/components/takeoff/trace-pick/createTracePickPoste";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { readManualPosteAllowed, refreshPosteLists } from "@/lib/takeoff/manual-poste-client";
import { postesLike } from "@/lib/takeoff/object-reading/screen";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";

const NONE = "none";

/** The postes of the affaire counted in units: the only ones a kind may feed. */
export function useCountedPostes(projectId: string) {
  const { data, error, mutate } = useSWR(["object-postes", projectId], () => fetchItemListSnapshot(projectId), { revalidateOnFocus: false });
  const items = data?.current?.items ?? [];
  /** Null without a poste; nothing yet while the list is read. */
  const label = (id: string | null) => (id === null ? null : items.find((item) => item.id === id)?.label ?? (data?.current ? "Poste supprimé" : ""));
  return { items: items.filter(({ expectedUnit }) => isTakeoffCountUnit(expectedUnit)), label, read: data !== undefined, unread: Boolean(error), reload: mutate };
}
export type CountedPostes = ReturnType<typeof useCountedPostes>;

/** Two postes of the same name are told apart by the section they stand in. */
function named(item: ItemListSnapshotItem, items: readonly ItemListSnapshotItem[]) {
  const section = item.sections?.at(-1)?.title;
  return section && items.some((other) => other.id !== item.id && other.label === item.label) ? `${item.label} - ${section}` : item.label;
}

/**
 * The poste a kind feeds: the one named like it, one of the list, or a new one, opened on this plan so that it receives
 * the count at once. `main`: choosing it is the one thing to do here.
 */
export function PostePicker({ projectId, jobId, kind, value, postes, main = false, onPick }: {
  projectId: string;
  jobId: string;
  kind: string;
  value: string | null;
  postes: CountedPostes;
  main?: boolean;
  onPick: (itemId: string | null) => void;
}) {
  const { mutate } = useSWRConfig();
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The same poste asked again after a lost answer is found by its intention, never added twice.
  const intent = useRef<{ label: string; key: string; written: "unanswered" | "accepted" | null } | null>(null);
  const alike = postesLike(kind, postes.items);

  async function create(label: string) {
    if (creating) return;
    if (intent.current?.label !== label) intent.current = { label, key: crypto.randomUUID(), written: null };
    const { key: intentKey, written } = intent.current;
    setCreating(true);
    setFailure(null);
    try {
      const { allowed } = await readManualPosteAllowed(projectId, jobId);
      const created = await createTracePickPoste(projectId, { intentKey, label, unit: "u", jobId: allowed ? jobId : null, written });
      if (!created.ok) {
        intent.current = { label, key: intentKey, written: created.written };
        setFailure(created.message);
        return;
      }
      intent.current = null;
      await postes.reload().catch(() => undefined);
      void refreshPosteLists(mutate, projectId);
      onPick(created.itemId);
    } catch (error) {
      setFailure(userErrorMessage(error, "Impossible de créer ce poste : réessayez."));
    } finally {
      setCreating(false);
    }
  }

  // A list not read yet, or not at all, offers no new poste: it may hold the one that is meant.
  const offer = value !== null || postes.unread || !postes.read ? null : alike.length === 1 ? { words: `Mettre dans « ${alike[0].label} »`, icon: null, act: () => onPick(alike[0].id) }
    : alike.length === 0 ? { words: `Créer « ${kind} »`, icon: <Plus aria-hidden="true" />, act: () => void create(kind) } : null;

  return (
    <div className="grid gap-2">
      {offer ? (
        <Button variant={main ? "primary" : "outline"} size="lg" className="pointer-coarse:min-h-11" loading={creating} leftIcon={offer.icon} onClick={offer.act}>
          <span className="truncate">{offer.words}</span>
        </Button>
      ) : null}
      <Combobox aria-label={`Poste de ${kind}`} size="lg" placeholder="Choisir un poste" value={value ?? ""} isLoading={creating}
        emptyMessage="Aucun poste compté en unités." createLabel={(label) => `Créer « ${label} »`} onCreate={(label) => void create(label)}
        options={[...(value ? [{ value: NONE, label: "Sans poste" }] : []), ...postes.items.map((item) => ({ value: item.id, label: named(item, postes.items) }))]}
        onValueChange={(next) => { if (next) onPick(next === NONE ? null : next); }} />
      {failure ? <p role="alert" className="text-sm text-danger">{failure}</p>
        : postes.unread ? <p role="alert" className="text-sm text-danger">La liste des postes n&apos;a pas pu être lue. <Button variant="link" onClick={() => void postes.reload()}>Réessayer</Button></p> : null}
    </div>
  );
}
