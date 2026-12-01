"use client";

import { usePathname, useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import type { z } from "zod";

import { loadAssistantMaterialTechnicians, saveAssistantMaterialFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { materialRequestHref } from "@/components/material-requests/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { assistantMaterialSubmitSchema, type AssistantMaterialDraft as MaterialDraft } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";
import { formatDecimalInput, parseDecimalInput } from "@/lib/numeric-input/parsers";

const SAVE_UNCONFIRMED = "L’enregistrement n’a pas été confirmé. Vous pouvez réessayer avec les mêmes informations.";

type MaterialAttempt = z.infer<typeof assistantMaterialSubmitSchema>;

function rememberedAttempt(key: string, projectId: string): MaterialAttempt | undefined {
  try {
    const stored = sessionStorage.getItem(key);
    if (!stored) return undefined;
    const attempt = assistantMaterialSubmitSchema.safeParse(JSON.parse(stored)).data;
    return attempt?.projectId === projectId ? attempt : undefined;
  } catch {
    return undefined;
  }
}

function rememberAttempt(key: string, attempt: MaterialAttempt) {
  try {
    const stored = JSON.stringify(attempt);
    sessionStorage.setItem(key, stored);
    return sessionStorage.getItem(key) === stored;
  } catch {
    return false;
  }
}

function forgetAttempt(key: string, attempt: MaterialAttempt) {
  try {
    if (rememberedAttempt(key, attempt.projectId)?.id === attempt.id) sessionStorage.removeItem(key);
  } catch { /* The same confirmation can still be recovered. */ }
}

export default function AssistantMaterialDraft({ owner, workflow, notice, onClose }: {
  owner: AssistantWorkflowOwner; workflow: MaterialDraft; notice?: string; onClose(): void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const fieldId = useId();
  const { projectId, fields } = workflow;
  const receiptKey = `assistant-material-draft:${owner.tenantId}:${owner.userId}:${projectId}`;
  const [attempt, setAttempt] = useState(() => rememberedAttempt(receiptKey, projectId));
  const [recoveryStep, setRecoveryStep] = useState<"pending" | "missing" | "editing">("pending");
  const initialFields = attempt ?? fields;
  const [form, setForm] = useState({
    productType: initialFields.productType, quantity: formatDecimalInput(initialFields.quantity),
    technicianId: attempt?.technicianId ?? "", unit: initialFields.unit ?? "",
    dimension: initialFields.dimension ?? "", neededOn: initialFields.neededOn ?? "",
  });
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState<string>();
  const { data: options, error: optionsError, mutate } = useSWR(
    ["assistant-material-technicians", owner.userId, owner.tenantId, projectId],
    async () => {
      const result = await loadAssistantMaterialTechnicians(owner, projectId);
      if (!result.ok) throw new Error(result.message);
      return result.data;
    },
    { shouldRetryOnError: false },
  );

  function update(field: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function showSaved(confirmed: MaterialAttempt) {
    forgetAttempt(receiptKey, confirmed);
    if (window.location.pathname === pathname) {
      onClose();
      router.push(materialRequestHref(projectId, confirmed.id));
    }
  }

  async function findSaved() {
    if (!attempt || inFlight.current) return;
    inFlight.current = true;
    setDiscovering(true);
    setRecoveryStep("pending");
    setError(undefined);
    try {
      const response = await fetch(`/api/affaires/${projectId}/material-requests/${attempt.id}`, { cache: "no-store" });
      if (response.status === 404) {
        setRecoveryStep("missing");
        setError("Cette demande est introuvable. Vous pouvez réessayer ou corriger les informations.");
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result?.data?.request?.id !== attempt.id) throw new Error();
      showSaved(attempt);
    } catch {
      setError("La demande précédente n’a pas pu être vérifiée.");
    } finally {
      inFlight.current = false;
      setDiscovering(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    let confirmed = attempt;
    if (!confirmed || recoveryStep === "editing") {
      const parsed = assistantMaterialSubmitSchema.safeParse({
        ...form, id: attempt?.id ?? crypto.randomUUID(), projectId,
        quantity: parseDecimalInput(form.quantity, { maxFractionDigits: 3 }),
        unit: form.unit.trim() || null, dimension: form.dimension.trim() || null, neededOn: form.neededOn || null,
      });
      if (!parsed.success) {
        setError("Indiquez un technicien, un article et une quantité positive avec au plus trois décimales.");
        return;
      }
      confirmed = parsed.data;
    }
    if (!rememberAttempt(receiptKey, confirmed)) {
      setError("Le stockage de session est indisponible. Autorisez-le dans le navigateur pour pouvoir reprendre l’enregistrement en cas d’interruption.");
      return;
    }
    inFlight.current = true;
    setAttempt(confirmed);
    setRecoveryStep("pending");
    setSaving(true);
    setError(undefined);
    try {
      const result = await saveAssistantMaterialFromPage(owner, confirmed);
      if (!result.ok) {
        if (!attempt && !("unconfirmed" in result)) {
          forgetAttempt(receiptKey, confirmed);
          setAttempt(undefined);
        }
        setError(result.message);
        return;
      }
      if (result.data !== confirmed.id) throw new Error();
      showSaved(confirmed);
    } catch {
      setError(SAVE_UNCONFIRMED);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const busy = saving || discovering;
  const recovery = Boolean(attempt) && recoveryStep !== "editing";
  const editable = !busy && !recovery;
  const readyToSave = recovery || options?.technicians.some(({ id }) => id === form.technicianId);
  const sourceText = attempt ? null : fields.sourceText;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !inFlight.current) onClose(); }}>
      <DialogContent showCloseButton={!busy} className="max-h-[calc(100dvh-2rem)] overflow-auto">
        <DialogHeader>
          <DialogTitle>Brouillon de demande de matériel</DialogTitle>
          <DialogDescription>
            {options ? `Affaire « ${options.projectName} ». ` : ""}Vérifiez la demande avant de l’enregistrer.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {notice && !attempt ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
          {recovery && !saving ? (
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm">Retrouvez la demande précédente ou réessayez avec les informations confirmées.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void findSaved()}>
                  {discovering ? "Vérification…" : "Retrouver la demande"}
                </Button>
                {recoveryStep === "missing" ? (
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
                    setRecoveryStep("editing");
                    setError(undefined);
                  }}>Corriger le brouillon</Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {optionsError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">
                {optionsError instanceof Error ? optionsError.message : "Impossible de charger les techniciens."}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => { void mutate().catch(() => {}); }}>Réessayer</Button>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor={fieldId + "-technician"}>Technicien</Label>
            <NativeSelect id={fieldId + "-technician"} value={form.technicianId} required
              disabled={!editable || !options?.technicians.length} onChange={(event) => update("technicianId", event.target.value)}>
              <option value="">{options ? "Sélectionner un technicien" : "Chargement des techniciens…"}</option>
              {options?.technicians.map((technician) => <option key={technician.id} value={technician.id}>{technician.name}</option>)}
            </NativeSelect>
            {options && !options.technicians.length ? <p role="status" className="text-sm text-muted-foreground">
              Ajoutez un technicien dans les demandes de matériel de l’affaire.
            </p> : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={fieldId + "-product"}>Article</Label>
            <Input id={fieldId + "-product"} required maxLength={200} disabled={!editable} value={form.productType}
              onChange={(event) => update("productType", event.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor={fieldId + "-quantity"}>Quantité</Label>
              <Input id={fieldId + "-quantity"} inputMode="decimal" maxLength={20} required disabled={!editable}
                value={form.quantity} onChange={(event) => update("quantity", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={fieldId + "-unit"}>Unité</Label>
              <Input id={fieldId + "-unit"} maxLength={20} disabled={!editable} value={form.unit}
                onChange={(event) => update("unit", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={fieldId + "-dimension"}>Dimension</Label>
              <Input id={fieldId + "-dimension"} maxLength={80} disabled={!editable}
                value={form.dimension} onChange={(event) => update("dimension", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={fieldId + "-date"}>Nécessaire le</Label>
              <Input id={fieldId + "-date"} type="date" disabled={!editable} value={form.neededOn}
                onChange={(event) => update("neededOn", event.target.value)} />
            </div>
          </div>
          {sourceText ? <blockquote className="break-words border-s-2 ps-3 text-sm text-muted-foreground">{sourceText}</blockquote> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{recovery ? "Fermer" : "Annuler"}</Button>
            <Button type="submit" disabled={busy || !readyToSave}>
              {saving ? "Enregistrement…" : recovery ? "Réessayer l’enregistrement" : "Enregistrer le brouillon"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
