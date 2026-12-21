// No imports: safe for client and server components.
export const legalDocuments = ['privacy', 'terms'] as const;
export type LegalDocument = typeof legalDocuments[number];
export type LegalLink = { url: string; anchorText: string; source: 'configured' | 'default' };
export type SupportLink = { url: string; anchorText: string };
/** `support` is present only when an operator has set a support contact. */
export type LegalLinks = Record<LegalDocument, LegalLink> & { support?: SupportLink };

/** Until an operator links an externally hosted page, use the Markdown drafts
 * in the public repository. Matches apps/api/src/legal-links.ts. */
export const legalLinkDefaults: Record<LegalDocument, { url: string; anchorText: string }> = {
  privacy: { url: 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/legal/privacy-notice.md', anchorText: 'Privacy notice' },
  terms: { url: 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/legal/terms-of-service.md', anchorText: 'Terms of service' },
};
export const defaultLegalLinks: LegalLinks = {
  privacy: { ...legalLinkDefaults.privacy, source: 'default' }, terms: { ...legalLinkDefaults.terms, source: 'default' },
};
/** Stable same-site addresses that redirect to the current page. Used where
 * the configured text cannot be read (client error pages, the sign-in theme). */
export const legalRedirectPath: Record<LegalDocument, string> = { privacy: '/legal/privacy', terms: '/legal/terms' };

