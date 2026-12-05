import styles from "./workspace.module.css";

/**
 * Class names for what goes inside a WorkspacePanel, so every tool screen lays its panels out alike:
 * - `body`: on `bodyClassName`, a column with 16 px of padding and gap;
 * - `section` and `sectionTitle`: a group of the body under a quiet sub-heading;
 * - `row`: a 36 px line, an optional `tick` first, then the label on one line and the data at the end (its last
 *   child stays whole); a button or a link with this class gets the hover;
 * - `rowSelected`: the selected row, on sand;
 * - `tick`: a 12 × 3 px colour mark that reads `--tick-color` (style={{ "--tick-color": "var(--brand-blue)" }}).
 */
export const workspaceContent: {
  body: string;
  section: string;
  sectionTitle: string;
  row: string;
  rowSelected: string;
  tick: string;
} = {
  body: styles.contentBody,
  section: styles.contentSection,
  sectionTitle: styles.contentSectionTitle,
  row: styles.contentRow,
  rowSelected: styles.contentRowSelected,
  tick: styles.contentTick,
};
