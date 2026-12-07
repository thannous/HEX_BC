"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";

import { affaireAddressNavigation } from "@/components/affaires/affaire-page-navigation";
import { useAffaireNavigationLanguage } from "@/components/affaires/use-affaire-navigation-language";
import type { PageNavigation } from "@/components/shell/page-navigation";
import type { AddressNavigationMember, AddressNavigationProps } from "@/components/shell/page-navigation-from-address";

type AddressReader = (
  address: { pathname: string; search: URLSearchParams },
  registrations: readonly PageNavigation[],
  member: AddressNavigationMember,
) => PageNavigation | null;

/** One reader per family of addresses listed in page-navigation-from-address.tsx; the first that answers wins. */
const READERS: readonly AddressReader[] = [affaireAddressNavigation];

/** Loaded on the addresses `hasAddressNavigation` recognises. It reads the query itself, so only it re-renders with it. */
export function AddressNavigation({ member, registrations, children }: AddressNavigationProps) {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  const navigation = useMemo(() => {
    const address = { pathname, search: new URLSearchParams(search) };
    for (const read of READERS) {
      const navigation = read(address, registrations, member);
      if (navigation) return navigation;
    }
    return null;
  }, [member, pathname, registrations, search]);
  const localized = useAffaireNavigationLanguage(navigation);
  return localized ? children(localized) : null;
}
