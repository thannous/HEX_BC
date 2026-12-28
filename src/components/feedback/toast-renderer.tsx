"use client";

import { useEffect, useMemo } from "react";
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";

import { createToaster, Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@/components/ui/toast";
import type { PendingToast, ToastController, ToastVariant } from "@/components/feedback/toast-provider";
import { cn } from "@/lib/utils";
import { followPageAnchor } from "@/lib/navigation/page-anchor";

const variants = {
  success: { icon: CircleCheckIcon, color: "text-success" },
  error: { icon: OctagonXIcon, color: "text-danger" },
  warning: { icon: TriangleAlertIcon, color: "text-warning" },
  info: { icon: InfoIcon, color: "text-info" },
};
/** Notices shown at once. */
const VISIBLE = 3;
type RendererProps = { connect: (controller: ToastController | null) => void };
const isAction = (value: unknown): value is { label: string; href: string } => typeof value === "object" && value !== null
  && typeof (value as { label?: unknown }).label === "string" && typeof (value as { href?: unknown }).href === "string";

export function ToastRenderer({ connect }: RendererProps) {
  // A queue of our own: UI SDK owns its timers, hover/focus pause and announcements.
  const toaster = useMemo(() => createToaster({ duration: 4000 }), []);
  const controller = useMemo<ToastController>(() => {
    // First in, first shown: a notice waits for one of the three places. Handed over at once, it would take the
    // oldest notice's place, which UI SDK then holds back with its timer stopped.
    let waiting: PendingToast[] = [];
    const shown = new Set<string>();
    const show = (notification: PendingToast) => {
      const variant = notification.variant ?? "info";
      shown.add(notification.id);
      toaster({
        id: notification.id,
        title: notification.title,
        description: notification.description,
        data: notification.action,
        type: variant,
        duration: notification.durationMs ?? 4000,
        priority: variant === "error" || variant === "warning" ? "assertive" : "polite",
        onDismiss: () => {
          shown.delete(notification.id);
          // UI SDK finishes this closing before it takes the next notice.
          queueMicrotask(admit);
        },
      });
    };
    const admit = () => {
      while (shown.size < VISIBLE && waiting.length > 0) show(waiting.shift()!);
    };
    return {
      push(notification: PendingToast) {
        if (shown.has(notification.id)) { show(notification); return; }
        waiting.push(notification);
        admit();
      },
      dismiss(id: string) {
        waiting = waiting.filter((entry) => entry.id !== id);
        toaster.dismiss(id);
      },
    };
  }, [toaster]);

  useEffect(() => {
    connect(controller);
    return () => connect(null);
  }, [connect, controller]);

  return <ToastRegion toaster={toaster} maxVisible={VISIBLE} aria-label="Notifications">
    {(notification) => {
      const { icon: Icon, color } = variants[notification.type as ToastVariant] ?? variants.info;
      return <Toast data-toast-id={notification.id}>
        <Icon aria-hidden="true" className={cn("mt-1 size-4 shrink-0", color)} />
        <div className="min-w-0 flex-1 space-y-1">
          <ToastTitle className="font-semibold" />
          {notification.description ? <ToastDescription /> : null}
          {isAction(notification.data) ? (
            <Link href={notification.data.href} onNavigate={followPageAnchor(notification.data.href)}
              className="text-sm font-medium underline underline-offset-2">{notification.data.label}</Link>
          ) : null}
        </div>
        <ToastClose />
      </Toast>;
    }}
  </ToastRegion>;
}
