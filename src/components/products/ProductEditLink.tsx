import Link from "next/link";

/** Keep the current kit and any unsaved changes open while editing its catalogue article. */
export function ProductEditLink({ productId, children }: {
  productId: string | null | undefined;
  children: string;
}) {
  if (!productId) return <span>{children}</span>;
  return (
    <Link
      href={`/dashboard/products?product_id=${encodeURIComponent(productId)}`}
      prefetch={false}
      target="_blank"
      rel="noopener"
      aria-label={`Modifier l’article ${children} (nouvel onglet)`}
      title="Modifier l’article dans un nouvel onglet"
      className="rounded-control text-primary underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      {children}
    </Link>
  );
}
