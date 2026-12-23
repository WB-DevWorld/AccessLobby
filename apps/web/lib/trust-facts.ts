/** Numbers the public trust page states. trust.test.ts compares each with the
 * code or configuration that enforces it, so the page cannot drift (TRU-001). */
export const trustFacts = { passwordMinimum: 12, signInRecordDays: 90, securityHistoryDays: 30, deletionDays: 30, approvalDays: 7, invitationAddressDays: 30 } as const;
export const securityReportUrl = 'https://github.com/WB-DevWorld/AccessLobby/security/advisories/new';
