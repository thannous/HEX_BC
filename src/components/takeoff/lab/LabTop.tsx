"use client";

import { usePathname } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { StateSign } from "@/components/ui/state-sign";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WorkspaceNav, WorkspaceNote, WorkspaceStrip } from "@/components/workspace";
import { formatInteger } from "@/components/takeoff/lab/lab-api";
import { LAB_VIEWS, useTakeoffLab } from "@/components/takeoff/lab/TakeoffLabShell";

// The lab's top row, one piece on its four screens: the screens at the start, the lab's name and state tags at the
// end, its warning under them. A Workspace screen puts them in its `top`, `topEnd` and `notice` slots; Stats, a page,
// renders LabTopRow above it.

/** The lab's four screens, for the Workspace's `top` slot. */
export function LabScreens() {
  const pathname = usePathname();
  return (
    <WorkspaceNav label="Écrans du labo" prefetch={false}
      items={LAB_VIEWS.map((view) => ({ href: view.href, label: view.label, current: pathname === view.href }))} />
  );
}

/** The lab's name and its four state tags, for the Workspace's `topEnd` slot. */
export function LabStateStrip() {
  const { state, refreshError } = useTakeoffLab();
  const budget = state.decisions.budget;
  const chatgptReady = state.chatgpt.connected && Boolean(state.chatgpt.model);
  return (
    <WorkspaceStrip label={<h1>Labo métré</h1>} className="flex-wrap">
      {/* Not configured, the lab's warning already says it, and why: the tag stays only when another warning takes its place. */}
      {state.configured || refreshError || !state.message ? (
        <Badge variant={state.configured ? "success" : "warning"}>
          <StateSign kind={state.configured ? "validated" : "proposed"} />
          {state.configured ? "Dataset configuré" : "Dataset non configuré"}
        </Badge>
      ) : null}
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} />} className="rounded-tag focus-visible:outline-2 focus-visible:outline-ring">
          <Badge variant={state.decisions.available ? "info" : "neutral"}>
            {budget.cap === null ? "Decisions : plafond invalide"
              : `Decisions ${formatInteger(budget.used)} / ${formatInteger(budget.cap)} jetons`}
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-sm">
          {state.decisions.available
            ? `Reste ${formatInteger(budget.remaining ?? 0)} jetons (TAKEOFF_LAB_DECISIONS_MAX_TOKENS). Appels sans usage : ${budget.calls_without_usage}.`
            : state.decisions.message}
        </TooltipContent>
      </Tooltip>
      <Badge variant={chatgptReady ? "info" : "neutral"}>
        {chatgptReady ? `ChatGPT · profil ${state.chatgpt.model}` : "ChatGPT non prêt"}
      </Badge>
      <Badge variant={state.api_key.status === "saved" ? "info" : "neutral"}>
        {state.api_key.status === "saved" ? `Clé API OpenAI · •••• ${state.api_key.suffix}`
          : state.api_key.status === "unavailable" ? "Clé API : indisponible sur cette installation" : "Clé API : aucune clé enregistrée"}
      </Badge>
    </WorkspaceStrip>
  );
}

/** The warning's id, for the button it disables (aria-describedby). */
const LAB_SHELL_NOTE_ID = "takeoff-lab-note";

/**
 * Whether a reason already reads in the lab's warning: the button it disables then points at it, never repeats it.
 * Returns the warning's id, or null when the reason has to be said beside the button.
 */
export function useLabNoteSaying(reason: string | null) {
  const { state, refreshError } = useTakeoffLab();
  return reason !== null && reason === (refreshError ?? state.message) ? LAB_SHELL_NOTE_ID : null;
}

/**
 * The lab's warning (« Dataset non configuré… », a failed refresh), for the Workspace's `notice` slot: whole at every
 * width, wrapping rather than cut, since it says why nothing can be launched.
 */
export function LabShellNote() {
  const { state, refreshError } = useTakeoffLab();
  const message = refreshError ?? state.message;
  if (!message) return null;
  return (
    <WorkspaceNote id={LAB_SHELL_NOTE_ID} tone="warning">
      <StateSign kind="proposed" />
      <span className="min-w-0 break-words">{message}</span>
    </WorkspaceNote>
  );
}

/**
 * The lab's top row above a page that is not a Workspace (Stats): the same screens and strip, at the place of the
 * frame's top row.
 */
export function LabTopRow() {
  return (
    <div className="flex shrink-0 flex-wrap items-start gap-2 p-2">
      <div className="flex min-w-0 flex-[1_1_auto] items-start"><LabScreens /></div>
      <div className="ml-auto flex max-w-full min-w-0 flex-none"><LabStateStrip /></div>
    </div>
  );
}
