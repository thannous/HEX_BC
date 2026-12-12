"use client";

import { useRouter } from "next/navigation";
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { z } from "zod";

import { resolveBusinessTargetFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { Button } from "@/components/ui/button";
import {
  businessActions, businessCommandSchema, businessCommandTool, businessItemRevision,
  type BusinessCommand, type BusinessScope,
} from "@/lib/assistant/business-command";
import type { BusinessTarget } from "@/lib/assistant/business-target-server";
import { modalDialogOpen } from "@/lib/assistant/dock-presentation";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { memberIsTyping } from "@/lib/webmcp/ui-agent-policy";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { businessPath, changedPage, occupied, runBusinessAction, sameDestination, targetName,
  type BusinessControllers, type BusinessReceipt } from "./business-action-page";

type Owner = { userId: string; tenantId: string };
type Screen = BusinessControllers & {
  pathname: string; scope: BusinessScope; enabled: boolean; blocked: boolean; show(): void;
};
type Request = { fromAgent: boolean; command: BusinessCommand; scope: BusinessScope; current(): boolean; target: BusinessTarget; expires: number };
type Notice = {
  text: string; pending?: Request; busy?: boolean; failure?: boolean;
  proposalId?: string; dialog?: boolean;
};
type Ticket = { from: string; to?: string; controller: AbortController };
type Execute = (value: unknown, signal: AbortSignal) => Promise<BusinessReceipt>;
export type BusinessActionsHandle = {
  capture(scope: BusinessScope, refuse?: (text: string) => void): Execute;
  resetConversation(): void;
};

const moved = { erreur: changedPage };
const unavailable = { erreur: "La demande n’a pas abouti. Vérifiez la page, les droits et la version avant de réessayer." };

function snapshot(screen: Screen) {
  const { round, review, scope } = screen;
  const href = window.location.href;
  const revision = itemRevision(screen);
  return (now: Screen) => href === window.location.href && now.enabled && now.pathname === window.location.pathname &&
    now.round === round && now.review === review && now.scope.projectId === scope.projectId &&
    now.scope.versionId === scope.versionId && now.scope.lineId === scope.lineId && itemRevision(now) === revision;
}

function itemRevision(screen: Screen) {
  const detail = screen.review?.shownDetail();
  return detail && typeof detail !== "string"
    ? JSON.stringify([businessItemRevision(detail.line.targets), detail.retention?.revision, detail.planIdentity]) : null;
}

/**
 * The dashboard survives a page change. Only the user's click can take a proposed
 * destination there. Keep a single short-lived request in this member's mounted
 * workspace, never in the URL, browser storage, the model's history or another thread.
 */
export function AssistantBusinessActions({ handle, owner, screen, webMcp }: {
  handle: Ref<BusinessActionsHandle>; owner: Owner; screen: Screen; webMcp: boolean;
}) {
  const router = useRouter();
  const live = useRef(screen);
  const ticket = useRef<Ticket | null>(null);
  const proposed = useRef<Request | null>(null);
  const generation = useRef(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const previous = useRef(screen.pathname);

  function cancel() {
    generation.current++;
    proposed.current = null;
    ticket.current?.controller.abort();
    ticket.current = null;
    setNotice(null);
  }

  useLayoutEffect(() => {
    live.current = screen;
    const work = ticket.current;
    if (previous.current !== screen.pathname || !screen.enabled) {
      previous.current = screen.pathname;
      if (!screen.enabled || !work?.to || work.to !== screen.pathname) cancel();
    }
  }, [screen]);
  useLayoutEffect(() => () => { ticket.current?.controller.abort(); ticket.current = null; }, []);

  // Once the member applies, dismisses or replaces a proposal, the card and the editor
  // are the authority. Never keep telling them that nothing was saved.
  const round = screen.round;
  useLayoutEffect(() => {
    function clear() { setNotice(current => current === notice ? null : current); }
    if (notice?.proposalId) {
      const check = () => { if (round?.store.read()?.proposal?.id !== notice.proposalId) clear(); };
      check();
      return round?.store.subscribe(check);
    }
    if (notice?.dialog) {
      const check = () => { if (!modalDialogOpen()) clear(); };
      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open", "aria-hidden"] });
      check();
      return () => observer.disconnect();
    }
  }, [notice, round]);

  async function execute(command: BusinessCommand, scope: BusinessScope, caller: AbortSignal, confirmed?: Request,
    refuse?: (text: string) => void, fromAgent = confirmed?.fromAgent ?? false): Promise<BusinessReceipt> {
    if (caller.aborted) return moved;
    if (ticket.current || proposed.current !== (confirmed ?? null)) {
      const erreur = "Terminez ou annulez la demande précédente avant d’en préparer une autre.";
      refuse?.(erreur);
      return { erreur };
    }
    proposed.current = null;
    const from = live.current.pathname;
    const unchanged = snapshot(live.current);
    const originCurrent = () => unchanged(live.current) && (!confirmed || confirmed.current());
    const own: Ticket = { from, controller: new AbortController() };
    ticket.current = own;
    const signal = AbortSignal.any([own.controller.signal, caller, AbortSignal.timeout(50_000)]);
    const current = () => ticket.current === own && !signal.aborted;
    const message = (result: BusinessReceipt, pending?: Request) => {
      if (current()) {
        proposed.current = pending ?? null;
        live.current.show();
        const simulation = command.action === "simuler_prix" && !pending;
        const decision = command.action === "preparer_mesure" || command.action === "proposer_dpgf";
        setNotice("erreur" in result ? { failure: true, text: result.erreur } : {
          text: result.message, pending,
          proposalId: simulation ? live.current.round?.store?.read()?.proposal?.id : undefined,
          dialog: decision && result.etat === "confirmation_attendue",
        });
      }
      return result;
    };
    setNotice({ busy: true, text: "Vérification de l’affaire et des droits…" });
    try {
      if (!originCurrent() || (confirmed && Date.now() >= confirmed.expires)) return message(moved);
      if (modalDialogOpen() || live.current.blocked) return message({ erreur: occupied });
      const response = await resolveBusinessTargetFromPage(owner, command, scope);
      if (!current() || !originCurrent() || (confirmed && Date.now() >= confirmed.expires)) return message(moved);
      if (modalDialogOpen() || live.current.blocked) return message({ erreur: occupied });
      if (!response.ok) return message({ erreur: response.message });
      let target = response.data;
      if (confirmed && !sameDestination(confirmed.target, target)) {
        return message({ erreur: "La cible ou sa révision a changé. Relancez la demande." });
      }
      const path = businessPath(target);
      const navigate = command.action !== "lire_total_devis" && from !== path;
      if (navigate && !confirmed) {
        const pending = { fromAgent, current: originCurrent, target, scope, command, expires: Date.now() + 180_000 };
        return message({ etat: "destination_a_confirmer", message: businessActions[command.action] + " · " + targetName(target) }, pending);
      }
      if (navigate) {
        if (memberIsTyping() || modalDialogOpen() || live.current.blocked) return message({ erreur: occupied });
        if (live.current.round?.blocksNavigation() ||
            !window.dispatchEvent(new Event("mergeone:check-navigation", { cancelable: true }))) {
          return message({ erreur: "Terminez la proposition ou enregistrez les modifications en cours avant de changer de page." });
        }
        own.to = path;
        setNotice({ busy: true, text: "Ouverture de " + targetName(target) + "…" });
        router.push(path);
        const deadline = Date.now() + 25_000;
        while (current() && Date.now() < deadline) {
          const next = live.current;
          if (next.pathname === path && window.location.pathname === path &&
            (command.action.startsWith("ouvrir_") || (target.page === "devis" && next.round?.versionId === target.versionId)
              || (target.page === "metre" && next.review?.projectId === target.projectId))) break;
          await new Promise(resolve => setTimeout(resolve, 60));
        }
        if (!current() || live.current.pathname !== path || window.location.pathname !== path) return message(moved);
        const destinationCurrent = snapshot(live.current);
        const arrival = window.location.href;
        const check = await resolveBusinessTargetFromPage(owner, command, scope);
        // A navigation-only request may finish mounting its editor during this read.
        const arrived = command.action.startsWith("ouvrir_") ? window.location.href === arrival && live.current.pathname === path
          : destinationCurrent(live.current);
        if (!current() || !arrived || !check.ok || !sameDestination(target, check.data)) return message(moved);
        target = check.data;
      }
      if (!current() || live.current.blocked) return message(moved);
      live.current.show();
      setNotice({ busy: true, text: businessActions[command.action] + "…" });
      // Only release the empty, just-sent composer. Never take focus from an editor or a new draft.
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && active.dataset.testid === "assistant-input" && !active.value) active.blur();
      const receipt = await runBusinessAction(target, command, scope, live.current, signal, fromAgent);
      return current() ? message(receipt) : moved;
    } catch {
      return message(unavailable);
    } finally {
      if (ticket.current === own) {
        ticket.current = null;
        if (signal.aborted) setNotice({ failure: true, text: "La demande a été interrompue. Vérifiez la page avant de reprendre." });
      }
    }
  }

  function capture(scope: BusinessScope, refuse?: (text: string) => void, fromAgent = false): Execute {
    const unchanged = snapshot(live.current);
    const start = generation.current;
    return async (value, signal) => {
      const parsed = businessCommandSchema.safeParse(value);
      if (!parsed.success) {
        refuse?.("Action ou critères non reconnus.");
        return { erreur: "Action ou critères non reconnus." };
      }
      if (start !== generation.current || signal.aborted) return moved;
      if (!unchanged(live.current)) {
        if (!ticket.current && !proposed.current) setNotice({ failure: true, text: changedPage });
        else refuse?.(changedPage);
        return moved;
      }
      return execute(parsed.data, scope, signal, undefined, refuse, fromAgent);
    };
  }
  useImperativeHandle(handle, () => ({ capture, resetConversation: cancel }));
  const executeFromBrowser = useRef<Execute | null>(null);
  useLayoutEffect(() => {
    executeFromBrowser.current = (value, signal) => {
      const detail = live.current.review?.shownDetail();
      const itemId = detail && typeof detail !== "string" ? detail.line.itemId : undefined;
      return capture({ ...live.current.scope, itemId }, undefined, true)(value, signal);
    };
    return () => { executeFromBrowser.current = null; };
  });
  const tools = useMemo<WebMcpTool[]>(() => [{
    name: businessCommandTool.name, description: businessCommandTool.description,
    inputSchema: z.toJSONSchema(businessCommandSchema), annotations: { untrustedContentHint: true },
    execute: (value, { signal }) => executeFromBrowser.current?.(value, signal) ?? Promise.resolve(moved),
  }], []);
  useWebMcpTools(webMcp && screen.enabled, tools);

  if (!notice) return null;
  const { pending } = notice;
  return (
    <div className="shrink-0 border-b border-(--workbook-composer-border) px-4 py-2 text-sm" data-testid="assistant-action">
      <p className="m-0 break-words" role={notice.failure ? "alert" : "status"}>{notice.text}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {pending && <Button type="button" size="sm" data-agent-confirm="Changer de page et vérifier la destination"
          onClick={() => void execute(pending.command, pending.scope, new AbortController().signal, pending)}>
          {pending.command.action.startsWith("ouvrir_") ? "Ouvrir" : "Ouvrir et préparer"}
        </Button>}
        <Button type="button" variant="ghost" size="xs" onClick={cancel}>{pending || notice.busy ? "Annuler" : "Masquer"}</Button>
      </div>
    </div>
  );
}
