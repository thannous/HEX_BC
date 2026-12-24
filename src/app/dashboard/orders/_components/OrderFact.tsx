import { NotFilled } from "@/components/ui/not-filled";

/** A fact of an order as the list's helpers write it: « - », their word for nothing, also goes to the exports. */
export function OrderFact({ children }: Readonly<{ children: string }>) {
  return children === "-" ? <NotFilled /> : <>{children}</>;
}
