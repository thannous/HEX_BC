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
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import {
  bodyStyle,
  containerStyle,
  contentStyle,
  footerStyle,
  headerStyle,
  hrStyle,
  logoTextStyle,
  titleStyle,
  totalLabelStyle,
  totalValueStyle,
  versionBadgeStyle,
} from "./styles";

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
