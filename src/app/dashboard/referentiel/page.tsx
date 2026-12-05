import { redirect } from "next/navigation";

import { REFERENTIEL_TABS } from "@/lib/navigation/section-tabs";

/** The référentiel opens on its first tab; this address stays for links and bookmarks made before the tabs. */
export default function ReferentielPage() {
  redirect(REFERENTIEL_TABS[0].href);
}
