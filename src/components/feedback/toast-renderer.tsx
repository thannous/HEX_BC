"use client";

import { useEffect, useMemo } from "react";
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";

import { createToaster, Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@/components/ui/toast";
import type { PendingToast, ToastController, ToastVariant } from "@/components/feedback/toast-provider";
import { cn } from "@/lib/utils";

const variants = {
  success: { icon: CircleCheckIcon, color: "text-success" },
  error: { icon: OctagonXIcon, color: "text-danger" },
  warning: { icon: TriangleAlertIcon, color: "text-warning" },
  info: { icon: InfoIcon, color: "text-info" },
};
type RendererProps = { connect: (controller: ToastController | null) => void };
const isAction = (value: unknown): value is { label: string; href: string } => typeof value === "object" && value !== null
  && typeof (value as { label?: unknown }).label === "string" && typeof (value as { href?: unknown }).href === "string";

export function ToastRenderer({ connect }: RendererProps) {
  // A queue of our own: UI SDK owns its order, timers, hover/focus pause and announcements.
  const toaster = useMemo(() => createToaster({ duration: 4000 }), []);
  const controller = useMemo<ToastController>(() => ({
    push(notification: PendingToast) {
      const variant = notification.variant ?? "info";
      toaster({
        id: notification.id,
        title: notification.title,
        description: notification.description,
        data: notification.action,
        type: variant,
        duration: notification.durationMs ?? 4000,
        priority: variant === "error" || variant === "warning" ? "assertive" : "polite",
      });
    },
    dismiss: (id: string) => { toaster.dismiss(id); },
  }), [toaster]);

  useEffect(() => {
    connect(controller);
    return () => connect(null);
  }, [connect, controller]);

  // Three notices show at once; the region holds the others, timers stopped, until there is room.
  return <ToastRegion toaster={toaster} maxVisible={3} aria-label="Notifications">
    {(notification) => {
      const { icon: Icon, color } = variants[notification.type as ToastVariant] ?? variants.info;
      return <Toast data-toast-id={notification.id}>
        <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", color)} />
        <div className="min-w-0 flex-1 space-y-1">
          <ToastTitle className="font-semibold" />
          {notification.description ? <ToastDescription /> : null}
          {isAction(notification.data) ? (
            <Link href={notification.data.href} className="text-sm font-medium underline underline-offset-2">{notification.data.label}</Link>
          ) : null}
        </div>
        <ToastClose />
      </Toast>;
    }}
  </ToastRegion>;
}
