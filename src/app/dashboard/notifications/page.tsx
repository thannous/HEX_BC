import {
  CircleCheckIcon, CircleSlashIcon, CircleXIcon, ClipboardCheckIcon, MailWarningIcon, TriangleAlertIcon,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardCollection, CardTitle } from "@/components/ui/card";
import { ASSEMBLIES_AWAITING_REVIEW_HREF, assemblyReviewWords } from "@/lib/estimates/assembly-review";
import { countAssembliesAwaitingReview } from "@/lib/estimates/assembly-review-server";
import { listTakeoffCompletionNotifications } from "@/lib/takeoff/completion-notifications";
import { formatTakeoffCompletionDate, TAKEOFF_COMPLETION_LABELS } from "@/lib/takeoff/completion-outcome";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { takeoffRequestNoticeHref } from "@/lib/takeoff/review-link";
import { takeoffCompletionFailureReason } from "@/lib/takeoff/visible-status";
import { cn } from "@/lib/utils";

import { markTakeoffCompletionRead } from "./actions";
import styles from "./notifications.module.css";

const deliveryLabels: Partial<Record<string, string>> = {
  unavailable: "Livraison indisponible",
  unknown: "Livraison à vérifier",
  failed: "Courriel non envoyé",
};

const noticeIcons = {
  success: { Icon: CircleCheckIcon, color: "text-success" },
  failure: { Icon: CircleXIcon, color: "text-danger" },
  partial: { Icon: TriangleAlertIcon, color: "text-warning" },
  canceled: { Icon: CircleSlashIcon, color: "text-muted-foreground" },
  delivery: { Icon: MailWarningIcon, color: "text-warning" },
};

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { page: rawPage } = await searchParams;
  const number = typeof rawPage === "string" ? Number(rawPage) : 1;
  const page = Number.isSafeInteger(number) && number > 0 && number < 1_000_000 ? number : 1;
  const [{ notifications, hasOlder, takeoffEnabled }, awaitingReview] = await Promise.all([
    listTakeoffCompletionNotifications(page), countAssembliesAwaitingReview(),
  ]);
  const linkClassName = cn(buttonVariants({ variant: "link" }), styles.link);
  const awaitingWords = assemblyReviewWords(awaitingReview);

  return (
    <section aria-label="Notifications" className={styles.page}>
      <PageHeader title="Notifications" />
      {/* What waits now, not a dated notice: it leaves the page once the ouvrages are validated. */}
      {awaitingReview > 0 && (
        <Card className={cn(styles.row, styles.standing)} role="status">
          <div className={styles.content}>
            <ClipboardCheckIcon aria-hidden="true" size={16} className={cn(styles.outcomeIcon, "text-warning")} />
            <div>
              <CardTitle className={styles.outcome}>{awaitingWords.waiting}</CardTitle>
              <p className={styles.detail}>{awaitingWords.consequence}</p>
            </div>
          </div>
          <CardAction className={styles.actions}>
            <Link href={ASSEMBLIES_AWAITING_REVIEW_HREF} className={linkClassName}>
              {awaitingWords.open}
            </Link>
          </CardAction>
        </Card>
      )}
      {notifications.length === 0 ? (
        <p className={styles.empty}>Vous n’avez aucune notification de métré.</p>
      ) : (
        <CardCollection aria-label="Notifications de métré" className={styles.list} uniformRows>
          {notifications.map((notice) => {
            const projectHref = `/dashboard/affaires/${notice.project_id}`;
            // The notice is delivered under the affaire's read rule; its job may be hidden from its requester by the
            // job's own rule (notice.job is then null). The review is offered only when the job is readable; the
            // job's end on the affaire's activity always is.
            const reviewHref = takeoffEnabled && notice.outcome === "success" && notice.job_id && notice.job
              ? takeoffReviewHref({
                projectId: notice.project_id, jobId: notice.job_id, versionId: notice.job.estimate_version_id,
              })
              : null;
            const activityHref = takeoffEnabled && notice.job_id
              ? `${projectHref}/takeoff?job=${encodeURIComponent(notice.job_id)}`
              : null;
            // The end of a launch request (no job of its own): the takeoff's zone on the affaire, with its reviews; for a
            // request read against the affaire's list, the table of items, the request's plans above it.
            const zoneHref = takeoffEnabled && notice.subject_kind === "request" && notice.request_id
              ? takeoffRequestNoticeHref(notice.project_id, notice.request_id, notice.readsList) : null;
            // A cached activity page may still show the job as pending.
            const NoticeLink = !reviewHref && activityHref ? "a" : Link;
            const deliveryLabel = deliveryLabels[notice.delivery_state];
            const pending = notice.pendingControls ?? 0;
            const { Icon, color } = noticeIcons[pending > 0 ? "partial" : notice.outcome === "success" && deliveryLabel ? "delivery" : notice.outcome];
            return (
              <li key={notice.id} id={notice.id}>
                <Card className={styles.row}>
                  <div className={styles.content}>
                    <Icon aria-hidden="true" size={16} className={cn(styles.outcomeIcon, color)} />
                    <div>
                      <CardTitle className={styles.outcome}>
                        {pending > 0 && notice.outcome === "success" ? "Contrôle partiel"
                          : notice.outcome === "success" && notice.pendingControls === null ? "Lecture terminée · contrôles à consulter"
                          : TAKEOFF_COMPLETION_LABELS[notice.outcome]}
                        {" · "}{notice.project?.name ?? "Affaire"}
                      </CardTitle>
                      <p className={styles.metadata}>
                        <time dateTime={notice.finished_at}>{formatTakeoffCompletionDate(notice.finished_at)}</time>
                        <Badge variant="neutral" size="sm" className={styles.readStatus}>
                          {notice.read_at ? "Lue" : "Non lue"}
                        </Badge>
                      </p>
                      {pending > 0 && <p className={styles.detail}>
                        {pending === 1 ? "1 ouvrage à vérifier" : pending + " ouvrages à vérifier"} dans « Suivi des analyses ».
                      </p>}
                      {notice.outcome === "failure" && (
                        <p className={styles.detail}>
                          {takeoffCompletionFailureReason(notice.reason_code ?? notice.job?.error_code)}
                        </p>
                      )}
                      {deliveryLabel && <p className={styles.detail}>{deliveryLabel}</p>}
                    </div>
                  </div>
                  <CardAction className={styles.actions}>
                    <NoticeLink href={reviewHref ?? activityHref ?? zoneHref ?? projectHref} className={linkClassName}>
                      {reviewHref ? "Ouvrir la revue" : activityHref ? "Ouvrir le suivi du métré"
                        : zoneHref ? notice.readsList ? "Ouvrir les postes du métré" : "Ouvrir l’état du métré" : "Ouvrir l’affaire"}
                    </NoticeLink>
                    {!notice.read_at && (
                      <form action={markTakeoffCompletionRead}>
                        <input type="hidden" name="notificationId" value={notice.id} />
                        <Button variant="outline" size="md" type="submit" className={styles.readButton}>Marquer comme lue</Button>
                      </form>
                    )}
                  </CardAction>
                </Card>
              </li>
            );
          })}
        </CardCollection>
      )}
      {(page > 1 || hasOlder) && (
        <nav aria-label="Pages de notifications" className={styles.pagination}>
          {page > 1 && <Link className={linkClassName} href={`?page=${page - 1}`}>Plus récentes</Link>}
          {hasOlder && <Link className={linkClassName} href={`?page=${page + 1}`}>Plus anciennes</Link>}
        </nav>
      )}
    </section>
  );
}
