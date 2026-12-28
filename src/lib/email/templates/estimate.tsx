import { clientText } from "@/lib/text/client-text";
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
import { DESIGN_TOKENS } from "@/lib/design-tokens";

import { PRELIMINARY_TITLE, PRELIMINARY_TEXT } from "@/lib/estimates/preliminary";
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
  projectName: rawProjectName,
  versionNumber,
  totalTtcFormatted,
  portalUrl,
  message,
  companyName: rawCompanyName,
  preliminary = false,
  historicalCopy = false,
}: EstimateEmailProps) {
  const projectName = clientText(rawProjectName);
  const companyName = clientText(rawCompanyName);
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
                {PRELIMINARY_TITLE}<br />{clientText(PRELIMINARY_TEXT)}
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

const messageStyle: React.CSSProperties = {
  color: DESIGN_TOKENS.foregroundSecondary,
  fontSize: "15px",
  lineHeight: "1.6",
  whiteSpace: "pre-line",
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
