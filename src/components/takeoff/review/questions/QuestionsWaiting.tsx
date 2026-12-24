import Link from "next/link";

import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { planReadingHref } from "@/lib/affaires/hub-panels";

import { answersLeft } from "./review-questions-model";
import { useQuestionList } from "./useQuestionList";

/** Before a takeoff is sent: the answers given on its plan since it was read, which its quantities do not hold. `postsHref`: a
 *  plan sent item by item, whose items take these lengths. */
export function QuestionsWaiting({ jobId, projectId, postsHref = null }: Readonly<{ jobId: string; projectId: string; postsHref?: string | null }>) {
  const { data } = useQuestionList(jobId, true);
  const left = data && answersLeft(data, { rereadHref: planReadingHref(projectId, jobId), postsHref });
  if (!left) return null;
  return (
    <Alert variant={postsHref ? "info" : "warning"}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="m-0 min-w-0">Réseaux à nommer : {left.words}</p>
        <Link href={left.href} className={buttonVariants({ variant: "outline", className: "h-11 px-4" })}>{left.go}</Link>
      </div>
    </Alert>
  );
}
