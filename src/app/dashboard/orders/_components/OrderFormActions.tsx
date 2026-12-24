import Link from "next/link";
import { useId } from "react";

import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";

type OrderFormActionsProps = {
  cancelHref: string;
  submitLabel: string;
  submitIcon?: React.ReactNode;
  loading: boolean;
  disabled?: boolean;
  validationMessage?: string | null;
  /** Submission error, shown next to the button that triggered it. */
  error?: string | null;
};

/**
 * Sticky footer of the order form: the A4 document is long, so the submit button and its
 * error stay in view while the user fills the lines.
 */
export function OrderFormActions({
  cancelHref,
  submitLabel,
  submitIcon,
  loading,
  disabled = false,
  validationMessage,
  error,
}: OrderFormActionsProps) {
  const validationId = useId();

  return (
    <StickyActionBar
      className="no-print"
      label={submitLabel}
      status={<span id={validationId}>{validationMessage}</span>}
    >
      {/* An alert of its own, beside the live status: read once. */}
      {error && !validationMessage ? <Alert variant="danger" className="basis-full py-2">{error}</Alert> : null}
      <Link href={cancelHref} className={buttonVariants({ variant: "outline", size: "md", className: "ms-auto" })}>
        Annuler
      </Link>
      <Button
        type="submit"
        variant="primary"
        loading={loading}
        disabled={disabled}
        aria-describedby={validationMessage ? validationId : undefined}
        leftIcon={submitIcon}
      >
        {submitLabel}
      </Button>
    </StickyActionBar>
  );
}
