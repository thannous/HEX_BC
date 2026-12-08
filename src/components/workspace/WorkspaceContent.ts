import styles from "./workspace.module.css";

/**
 * Class names for what goes inside a WorkspacePanel, so every tool screen lays its panels out alike:
 * - `body`: on `bodyClassName`, a column with 16 px of padding and gap;
 * - `flush`: on `bodyClassName`, no padding, for content that runs to the panel's edges (columns side by side, a
 *   `.register-table`, whose own edge lines it up);
 * - `section` and `sectionTitle`: a group of the body under a quiet sub-heading;
 * - `row`: a 36 px line, an optional `tick` first, then the label on one line and the data at the end (its last
 *   child stays whole); a button or a link with this class gets the hover;
 * - `rowSelected`: the selected row, on sand;
 * - `tick`: a 12 × 3 px colour mark that reads `--tick-color` (style={{ "--tick-color": "var(--brand-blue)" }});
 * - `windowHeader`: the heading row of a window drawn outside WorkspacePanel: its `h2` title, then WorkspaceWindowClose;
 * - `windowLocked`: under that row, why the window is held as it is, as a locked WorkspacePanel says it.
 */
export const workspaceContent: {
  body: string;
  flush: string;
  section: string;
  sectionTitle: string;
  row: string;
  rowSelected: string;
  tick: string;
  windowHeader: string;
  windowLocked: string;
} = {
  body: styles.contentBody,
  flush: styles.contentBodyFlush,
  section: styles.contentSection,
  sectionTitle: styles.contentSectionTitle,
  row: styles.contentRow,
  rowSelected: styles.contentRowSelected,
  tick: styles.contentTick,
  windowHeader: styles.windowHeader,
  windowLocked: styles.windowLocked,
};
