import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import { DESIGN_TOKENS, withAlpha } from "@/lib/design-tokens";

export type AcceptanceConfirmationEmailProps = {
  projectName: string;
  versionNumber: number;
  totalTtcFormatted: string;
  acceptedAt: string;
  companyName: string;
};


export function AcceptanceConfirmationEmailTemplate({
  projectName,
  versionNumber,
  totalTtcFormatted,
  acceptedAt,
  companyName,
}: AcceptanceConfirmationEmailProps) {
  return (
    <Html lang="fr">
      <Head />
      <Preview>{`Devis V${versionNumber} accepté - ${projectName}`}</Preview>
      <Body style={bodyStyle}>
        <Container style={containerStyle}>
          <Section style={headerStyle}>
            <Heading as="h1" style={logoTextStyle}>
              {companyName}
            </Heading>
          </Section>

          <Section style={contentStyle}>
            <Heading as="h2" style={titleStyle}>
              Devis accepté - {projectName}
            </Heading>
            <Text style={versionBadgeStyle}>Version V{versionNumber}</Text>
          </Section>

          <Section style={contentStyle}>
            <div style={confirmationBoxStyle}>
              <Text style={confirmationTextStyle}>
                Votre devis a bien été accepté le {acceptedAt}.
              </Text>
            </div>
          </Section>

          <Hr style={hrStyle} />

          <Section style={contentStyle}>
            <Text style={totalLabelStyle}>Montant TTC</Text>
            <Text style={totalValueStyle}>{totalTtcFormatted}</Text>
          </Section>

          <Hr style={hrStyle} />

          <Section style={contentStyle}>
            <Text style={footerStyle}>
              Ce message est un accuse de réception automatique envoyé par{" "}
              {companyName}. Un interlocuteur vous contactera prochainement pour
              la suite du projet.
            </Text>
            <Text style={footerStyle}>Merci pour votre confiance.</Text>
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

const confirmationBoxStyle: React.CSSProperties = {
  backgroundColor: DESIGN_TOKENS.successLight,
  border: `1px solid ${DESIGN_TOKENS.successBorder}`,
  borderRadius: "8px",
  padding: "16px 20px",
};

const confirmationTextStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.success,
  fontSize: "15px",
  fontWeight: 600,
  lineHeight: "1.5",
  margin: 0,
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

const footerStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.subtleForeground,
  fontSize: "12px",
  lineHeight: "1.5",
  marginBottom: "8px",
};
