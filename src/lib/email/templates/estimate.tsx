import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import { DESIGN_TOKENS, withAlpha } from "@/lib/design-tokens";

import { PRELIMINARY_TITLE, PRELIMINARY_TEXT } from "@/lib/estimates/preliminary";

export type EstimateEmailProps = {
  preliminary?: boolean;
  projectName: string;
  versionNumber: number;
  totalTtcFormatted: string;
  portalUrl: string;
  message: string;
  companyName: string;
  historicalCopy?: boolean;
};


export function EstimateEmailTemplate({
  projectName,
  versionNumber,
  totalTtcFormatted,
  portalUrl,
  message,
  companyName,
  preliminary = false,
  historicalCopy = false,
}: EstimateEmailProps) {
  const label = preliminary ? "Préchiffrage" : "Devis";
  return (
    <Html lang="fr">
      <Head />
      <Preview>{`${label} V${versionNumber} - ${projectName}`}</Preview>
      <Body style={bodyStyle}>
        <Container style={containerStyle}>
          <Section style={headerStyle}>
            <Heading as="h1" style={logoTextStyle}>
              {companyName}
            </Heading>
          </Section>

          <Section style={contentStyle}>
            <Heading as="h2" style={titleStyle}>
              {label} - {projectName}
            </Heading>
            <Text style={versionBadgeStyle}>Version V{versionNumber}</Text>
          </Section>

          <Section style={contentStyle}>
            <Text style={messageStyle}>{message}</Text>
            {historicalCopy ? (
              <Text style={messageStyle}>
                Ce renvoi conserve le PDF original du devis. Les informations
                détaillées de cette ancienne offre sont disponibles dans sa pièce jointe.
              </Text>
            ) : null}
          </Section>

          <Hr style={hrStyle} />

          <Section style={contentStyle}>
            <Text style={totalLabelStyle}>Montant TTC</Text>
            <Text style={totalValueStyle}>{totalTtcFormatted}</Text>
          </Section>

          <Section style={ctaSectionStyle}>
            <Link href={portalUrl} style={ctaButtonStyle}>
              {preliminary ? "Consulter le préchiffrage" : "Consulter le devis"}
            </Link>
          </Section>

          <Hr style={hrStyle} />

          <Section style={contentStyle}>
            {preliminary ? (
              <Text style={{ ...messageStyle, color: DESIGN_TOKENS.danger, fontWeight: 700 }}>
                {PRELIMINARY_TITLE}<br />{PRELIMINARY_TEXT}
              </Text>
            ) : (
              <Text style={footerStyle}>
                Ce devis vous a été transmis par {companyName}. Vous pouvez le
                consulter, l&apos;accepter ou le refuser en ligne via le lien
                ci-dessus.
              </Text>
            )}
            <Text style={footerStyle}>
              Si vous avez des questions, contactez directement votre
              interlocuteur.
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

// ---------------------------------------------------------------------------
// Styles (inline for email compatibility)
// ---------------------------------------------------------------------------

const bodyStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.background,
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  margin: 0,
  padding: 0,
};

const containerStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.surface,
  maxWidth: "600px",
  margin: "40px auto",
  borderRadius: "8px",
  overflow: "hidden",
  border: `1px solid ${DESIGN_TOKENS.border}`,
};

const headerStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.brandBlue,
  padding: "24px 32px",
};

const logoTextStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.onDark,
  fontSize: "18px",
  fontWeight: 700,
  margin: 0,
};

const contentStyle: React.CSSProperties = {
  padding: "0 32px",
};

const titleStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.brandBlue,
  fontSize: "22px",
  fontWeight: 700,
  marginTop: "28px",
  marginBottom: "4px",
};

const versionBadgeStyle: React.CSSProperties = {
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

const messageStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.foregroundSecondary,
  fontSize: "15px",
  lineHeight: "1.6",
  whiteSpace: "pre-line",
};

const hrStyle: React.CSSProperties = {
  borderColor: DESIGN_TOKENS.border,
  margin: "24px 32px",
};

const totalLabelStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.mutedForeground,
  fontSize: "13px",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  marginBottom: "2px",
};

const totalValueStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.brandBlue,
  fontSize: "28px",
  fontWeight: 700,
  marginTop: "0",
  marginBottom: "8px",
};

const ctaSectionStyle: React.CSSProperties = {
  textAlign: "center",
  padding: "8px 32px 24px",
};

const ctaButtonStyle: React.CSSProperties = {
  display: "inline-block",
  backgroundColor: DESIGN_TOKENS.brandBlue,
  color: DESIGN_TOKENS.onDark,
  fontSize: "15px",
  fontWeight: 600,
  padding: "12px 28px",
  borderRadius: "8px",
  textDecoration: "none",
};

const footerStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.subtleForeground,
  fontSize: "12px",
  lineHeight: "1.5",
  marginBottom: "8px",
};
