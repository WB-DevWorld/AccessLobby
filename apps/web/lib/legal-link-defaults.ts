// No imports: safe for client and server components.
export const legalDocuments = ['privacy', 'terms'] as const;
export type LegalDocument = typeof legalDocuments[number];
export type LegalLink = { url: string; anchorText: string; source: 'configured' | 'default' };
export type SupportLink = { url: string; anchorText: string };
/** `support` is present only when an operator has set a support contact. */
export type LegalLinks = Record<LegalDocument, LegalLink> & { support?: SupportLink };

/** Until an operator links another page, use the text on this website, which
 * comes from docs/legal (LEG-004). */
export const legalLinkDefaults: Record<LegalDocument, { url: string; anchorText: string }> = {
  privacy: { url: '/legal/privacy', anchorText: 'Privacy notice' },
  terms: { url: '/legal/terms', anchorText: 'Terms of service' },
};
export const defaultLegalLinks: LegalLinks = {
  privacy: { ...legalLinkDefaults.privacy, source: 'default' }, terms: { ...legalLinkDefaults.terms, source: 'default' },
};
/** Stable same-site addresses that show the text, or redirect to the page an operator linked. Used where
 * the configured text cannot be read (client error pages, the sign-in theme). */
export const legalRedirectPath: Record<LegalDocument, string> = { privacy: '/legal/privacy', terms: '/legal/terms' };

