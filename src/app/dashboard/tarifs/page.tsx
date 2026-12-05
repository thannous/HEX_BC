import { redirect } from "next/navigation";

import { TARIFS_TABS } from "@/lib/navigation/section-tabs";

/** The tarifs open on their first tab; this address stays for links and bookmarks made before the tabs. */
export default function TarifsPage() {
  redirect(TARIFS_TABS[0].href);
}
