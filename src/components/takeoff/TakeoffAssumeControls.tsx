"use client";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import Link from "next/link";

import { assumeTakeoffLaunchRequestAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { Button, buttonVariants } from "@/components/ui/button";
import { launchProfileAction, launchProfileError, waitingMessage } from "@/lib/takeoff/launch-profile";
import { TakeoffReasonText } from "./TakeoffReasonText";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import type { TakeoffLaunchGestureResult } from "@/lib/takeoff/launch-payer-server";
import { TAKEOFF_PAYMENT_CHOICE_REQUIRED } from "@/lib/takeoff/payment-choice";
import { cn } from "@/lib/utils";
import { TakeoffPaymentFields } from "./TakeoffPaymentFields";
import { useTakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

export function TakeoffAssumeControls({ projectId, requestId, revision, action, label, busyLabel, size = "sm", className, wrapperClassName, waitingReason, onChanged, onSource, beforeConfirm, onBusyChange, requireExplicitPayment = false, disabled = false }: {
  projectId: string;
  requestId: string;
  revision: number;
  action: "take_on" | "resume";
  label: string;
  busyLabel: string;
  size?: "sm" | "md";
  className?: string;
  /** The button sizes itself against this wrapper: give it the width the button must fill. */
  wrapperClassName?: string;
  /** In a waiting card, present the blocker and its remedy beside the chosen source. */
  waitingReason?: { code?: string; message: string };
  onChanged: (result: TakeoffLaunchGestureResult | null, viaKey: boolean) => void;
  /** Whether the gesture reads « avec ma clé API »: the text beside it then names no plan to resume with. */
  onSource?: (viaKey: boolean) => void;
  beforeConfirm?: () => Promise<unknown>;
  onBusyChange?: (busy: boolean) => void;
  requireExplicitPayment?: boolean;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; reloadSettings?: true } | null>(null);
  const [explicitRequired, setExplicitRequired] = useState(false);
  const settings = useTakeoffPaymentSettings(projectId, requestId, explicitRequired || requireExplicitPayment);
  const viaKey = settings.value.source === "personal_api_key";
  const choice = settings.choice;
  const profileLink = useRef<HTMLAnchorElement>(null);
  const [visitingProfile, setVisitingProfile] = useState(false);
  const [checkedProfile, setCheckedProfile] = useState(false);
  const { reload } = settings;
  useEffect(() => {
    if (!visitingProfile) return;
    // Read only the saved options on return. A resume always needs its own click.
    let checked = false;
    function checkProfile() {
      if (checked || document.hidden) return;
      checked = true;
      setVisitingProfile(false);
      setCheckedProfile(true);
      setError(previous => previous?.reloadSettings ? previous : null);
      reload();
    }
    window.addEventListener("focus", checkProfile);
    document.addEventListener("visibilitychange", checkProfile);
    return () => {
      window.removeEventListener("focus", checkProfile);
      document.removeEventListener("visibilitychange", checkProfile);
    };
  }, [reload, visitingProfile]);
  const errorCode = error && launchProfileError(error.message);
  const code = errorCode ?? waitingReason?.code;
  const profile = launchProfileAction(code);
  // The default may be unavailable (e.g. a removed key). Keep its repair link until another source is chosen.
  const matchesSource = !settings.value.source || viaKey === (code === "API_KEY_CONNECTION_CHANGED");
  const connected = checkedProfile && settings.ready && !settings.loading && !error && matchesSource && profile &&
    (viaKey ? settings.sources.personal_api_key?.available
      : settings.value.source === "chatgpt_plan" && settings.sources.chatgpt_plan?.available &&
        settings.sources.chatgpt_plan.models?.some(model => model.id === settings.shown.preferences?.model));
  // The request can predate a change of profile. A different source still requires an explicit choice.
  const planHeld = waitingReason?.code === "CHATGPT_NOT_CONNECTED" && !errorCode;
  const chooseSource = planHeld && Boolean(settings.data) && !viaKey && !settings.sources.chatgpt_plan?.available
    && settings.sources.personal_api_key?.available === true;
  const sourceReady = planHeld && settings.ready && settings.explicitChoice && !settings.loading;
  const remedy = chooseSource
    ? { href: "/dashboard/profile#section-reglages-ia-par-defaut", label: "Choisir ma source par défaut" }
    : matchesSource && !connected && !sourceReady && !(planHeld && settings.loading) ? profile : null;
  const reason = waitingReason && (errorCode && matchesSource ? error?.message
    : chooseSource || (planHeld && (settings.loading || error)) ? null
    : connected || sourceReady ? "Réglages IA disponibles. Reprenez le métré pour démarrer la lecture."
    : waitingMessage(waitingReason, viaKey));
  const repeated = error && error.message === reason;
  useEffect(() => {
    if (error && error.message === reason) profileLink.current?.focus();
  }, [error, reason]);
  // The source comes with the options, read after the first render, or from the member's own choice.
  useEffect(() => { onSource?.(viaKey); }, [onSource, viaKey]);

  const waitingForChoice = chooseSource || (planHeld && settings.loading);
  const blocked = disabled || busy || waitingForChoice || !settings.ready || Boolean(error?.reloadSettings) || (checkedProfile && settings.loading);
  const actionLabel = waitingForChoice || (!settings.value.source && !settings.ready && code === "API_KEY_CONNECTION_CHANGED")
    ? action === "resume" ? "Reprendre le métré" : "Prendre en charge le métré"
    : viaKey ? action === "resume" ? "Reprendre avec ma clé API" : "Prendre en charge avec ma clé API" : label;
  async function confirm() {
    if (blocked) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      if (!await settings.checkProfilePlan()) {
        setError({ message: "Le compte ou les réglages IA ont changé. Rechargez les réglages avant de reprendre.", reloadSettings: true });
        return;
      }
      try {
        if (beforeConfirm) await beforeConfirm();
      } catch (cause) {
        setError({ message: cause instanceof TakeoffActionError ? cause.message : "Impossible d’enregistrer les options du métré. Réessayez." });
        return;
      }
      const result = await assumeTakeoffLaunchRequestAction({ projectId, requestId, seenRevision: revision,
        action, ...(choice && { paymentChoice: choice }),
        ...(!choice && settings.data?.chatGptConnectionId && settings.pinnedSetting &&
          { expectedPlan: { ...settings.pinnedSetting, authorizationId: settings.data.chatGptConnectionId } }) });
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === TAKEOFF_PAYMENT_CHOICE_REQUIRED) setExplicitRequired(true);
      }
      if (result.ok) wakeAnalysisProgress();
      onChanged(result.ok ? result.data : null, viaKey);
    } catch {
      setError({ message: "Impossible de prendre en charge le métré. Réessayez." });
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return <div className={cn("min-w-0 space-y-2", wrapperClassName)}>
    {reason && <p role="status" className="text-sm leading-relaxed text-foreground-secondary">
      <TakeoffReasonText message={reason} />
    </p>}
    <TakeoffPaymentFields settings={settings} offerKey={chooseSource} disabled={disabled || busy} stale={error?.reloadSettings}
      ceilingScope={action === "resume" ? "les lectures reprises" : "les lectures que vous prenez en charge"}
      onChange={() => { if (!error?.reloadSettings) setError(null); }}
      onReload={() => { setError(null); settings.reload({ live: true }); }} />
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {remedy && <Link ref={profileLink} href={remedy.href} target="_blank" rel="noopener noreferrer"
        onClick={() => setVisitingProfile(true)}
        className={buttonVariants({ size, variant: "primary", className: "max-w-full h-auto min-h-8 whitespace-normal py-1 text-center pointer-coarse:min-h-11" })}>
        {remedy.label}<ExternalLink aria-hidden="true" /><span className="sr-only"> dans Mon profil (nouvel onglet)</span>
      </Link>}
      <Button type="button" variant={remedy ? "outline" : "primary"} size={size}
        className={cn("max-w-full h-auto whitespace-normal py-1", size === "sm" ? "min-h-8" : "min-h-9", className)}
        disabled={blocked}
        onClick={() => void confirm()}>
        {busy ? busyLabel : actionLabel}
      </Button>
    </div>
    {error && !repeated && <p className="text-sm text-danger" role="alert"><TakeoffReasonText message={error.message} /></p>}
  </div>;
}
