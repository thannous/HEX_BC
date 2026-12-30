"use client";

import { useState, type ReactNode } from "react";
import { LightbulbIcon, ListChecksIcon } from "lucide-react";

import { suggestCockpitNextActionAction } from "@/app/dashboard/affaires/_actions/cockpit-decisions";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import type { CockpitDecisionSuggestion } from "@/lib/cockpit/decision-assistance";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";

import { CockpitCommandBar } from "./CockpitCommandBar";
import { CockpitManageDialog } from "./CockpitManageDialog";

/**
 * The estimate's suggested next steps: the first of them in the page (`strip`), and in the head's menu (`menuItems`)
 * what is asked now and then, the advice on the next one and the choice of those that show.
 */
export function useCockpitActions({ projectId, suggestions, offered, onExecute, onToggle }: {
  projectId: string;
  /** Every visible suggestion of the affaire: what the advice chooses from. */
  suggestions: CockpitSuggestion[];
  /** Those of the estimate, the hidden ones included. */
  offered: CockpitSuggestion[];
  onExecute: (suggestion: CockpitSuggestion) => void;
  onToggle: (input: { actionId: string; isHidden?: boolean; isPinned?: boolean }) => void;
}): { menuItems: ReactNode; strip: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState(false);
  const [result, setResult] = useState<{ value: CockpitDecisionSuggestion; candidates: string } | null>(null);
  const candidateIds = suggestions.filter((suggestion) => !suggestion.isHidden).map((suggestion) => suggestion.actionId);
  const candidates = JSON.stringify(suggestions);
  const current = result?.candidates === candidates ? result.value : null;
  const selected = current?.action_id ? suggestions.find((suggestion) => suggestion.actionId === current.action_id && !suggestion.isHidden && !suggestion.isPinned) : null;

  async function suggest() {
    setBusy(true);
    setResult(null);
    try {
      const value = await suggestCockpitNextActionAction({ projectId, candidateIds });
      setResult({ value, candidates });
    } catch {
      setResult({ candidates, value: { status: "to_review", action_id: null, request_fingerprint: null,
        message: "Le conseil d'action est indisponible. Choisissez une action proposée." } });
    } finally { setBusy(false); }
  }

  if (offered.length === 0) return { menuItems: null, strip: null };
  return {
    menuItems: <>
      <DropdownMenuSeparator className="first:hidden" />
      <DropdownMenuItem disabled={busy || candidateIds.length === 0} onSelect={() => void suggest()}>
        <LightbulbIcon aria-hidden="true" />
        <span className="min-w-0 max-w-64 whitespace-normal">
          Conseiller la prochaine action
          <span className="block text-xs text-muted-foreground">Decisions utilise un accès API distinct lorsqu&apos;il est activé.</span>
        </span>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setManaging(true)}>
        <ListChecksIcon aria-hidden="true" />
        Gérer les actions proposées
      </DropdownMenuItem>
    </>,
    strip: <>
      {busy || current || offered.some((suggestion) => !suggestion.isHidden) ? <div className="flex flex-col gap-2">
        <CockpitCommandBar suggestions={offered} onExecute={onExecute} />
        {busy || current ? <p className="text-sm text-muted-foreground" role="status">
          {busy ? "Conseil en cours…" : <>
            {selected ? <><strong className="text-foreground">Proposition : {selected.label}.</strong>{" "}</> : null}
            {current?.message}
          </>}
        </p> : null}
      </div> : null}
      <CockpitManageDialog open={managing} onOpenChange={setManaging} suggestions={offered} onToggle={onToggle} />
    </>,
  };
}
