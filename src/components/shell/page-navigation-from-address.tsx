"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

import type { PageNavigation } from "@/components/shell/page-navigation";
import { parseAffaireRoute } from "@/lib/affaires/affaire-route";

/**
 * The addresses whose pages hand the shell their own navigation. A page that registers one adds its address here and
 * its reader in address-navigation.tsx: the shell shows a registration only on an address a reader recognises, and the
 * reader gives the sidebar from the first paint, before any registration.
 */
const ADDRESSES_WITH_NAVIGATION: ReadonlyArray<(pathname: string) => boolean> = [
  (pathname) => parseAffaireRoute(pathname) !== null,
];

export function hasAddressNavigation(pathname: string) {
  return ADDRESSES_WITH_NAVIGATION.some((matches) => matches(pathname));
}

/** What the shell knows of the member when it reads an address: their role and the modules that may be on. */
export type AddressNavigationMember = { takeoffEnabled: boolean; role: string | null };

export type AddressNavigationProps = {
  member: AddressNavigationMember;
  /** Every navigation the mounted pages registered. */
  registrations: readonly PageNavigation[];
  children: (navigation: PageNavigation) => ReactNode;
};

/**
 * The navigation the address stands for: a page's registration, or until then (server render, hydration) the same
 * items read from the address alone, so the sidebar is there from the first paint and the content never moves when
 * the registration lands. The readers, their labels and icons load with these addresses, not with every page.
 */
export const AddressNavigation = dynamic<AddressNavigationProps>(
  () => import("@/components/shell/address-navigation").then((module) => module.AddressNavigation),
);
