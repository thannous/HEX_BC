import { DESIGN_TOKENS, withAlpha } from "@/lib/design-tokens";

/** Styles shared by the e-mail templates (inline for email compatibility). */

export const bodyStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.background,
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  margin: 0,
  padding: 0,
};

export const containerStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.surface,
  maxWidth: "600px",
  margin: "40px auto",
  borderRadius: "8px",
  overflow: "hidden",
  border: `1px solid ${DESIGN_TOKENS.border}`,
};

export const headerStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.brandBlue,
  padding: "24px 32px",
};

export const logoTextStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.onDark,
  fontSize: "18px",
  fontWeight: 700,
  margin: 0,
};

export const contentStyle: React.CSSProperties = {
  padding: "0 32px",
};

export const titleStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.brandBlue,
  fontSize: "22px",
  fontWeight: 700,
  marginTop: "28px",
  marginBottom: "4px",
};

export const versionBadgeStyle: React.CSSProperties = {
  display: "inline-block",
  backgroundColor: withAlpha(DESIGN_TOKENS.brandBlue, 0.1),
  color: DESIGN_TOKENS.brandBlue,
  fontSize: "13px",
  fontWeight: 700,
  fontFamily: "monospace",
  padding: "4px 10px",
  borderRadius: "6px",
  marginTop: "0",
  marginBottom: "16px",
};

export const hrStyle: React.CSSProperties = {
  borderColor: DESIGN_TOKENS.border,
  margin: "24px 32px",
};

export const totalLabelStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.mutedForeground,
  fontSize: "13px",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  marginBottom: "2px",
};

export const totalValueStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.brandBlue,
  fontSize: "28px",
  fontWeight: 700,
  marginTop: "0",
  marginBottom: "8px",
};

export const footerStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.subtleForeground,
  fontSize: "12px",
  lineHeight: "1.5",
  marginBottom: "8px",
};
