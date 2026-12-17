import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Keep the table's wrapping and density while opening the same dialog as the row menu. */
export function EditCellButton({
  children, className, disabled, onClick,
}: {
  children: string;
  className?: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="link"
      aria-haspopup="dialog"
      aria-label={`Modifier ${children}`}
      title={children}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "block min-w-0 max-w-full shrink cursor-pointer rounded-sm text-left font-normal whitespace-normal wrap-anywhere hover:text-primary focus-visible:underline",
        className,
      )}
    >
      {children}
    </Button>
  );
}
