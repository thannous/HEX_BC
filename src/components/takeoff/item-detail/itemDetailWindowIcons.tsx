import { ClipboardList, Info, Layers, ListChecks, ReceiptText, ScanSearch, Search } from "lucide-react";

/**
 * The icon of each window of the detail, one source for its button in the end rail (ItemDetailWindowsRail) and its
 * heading (WorkspacePanel `icon`), so the eye pairs a window with its button. The tools' own windows keep theirs beside
 * their buttons: HAND_MEASURES_WINDOW_ICON, COUNT_MARKS_WINDOW_ICON.
 */
export const ITEM_DETAIL_WINDOW_ICONS = {
  postes: <ListChecks />,
  poste: <ClipboardList />,
  findings: <ScanSearch />,
  recherche: <Search />,
  calques: <Layers />,
  cadre: <Info />,
  apport: <ReceiptText />,
} as const;
