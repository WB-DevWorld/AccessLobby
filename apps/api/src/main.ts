import 'reflect-metadata';
import { All, Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createDatabasePool } from './database.js';
import { lockRequestAuthentication, RequestAuthenticationError } from './request-authentication.js';
import { RequestBudgets, loadRequestBudgetConfig, shareRequestBudget, type PrivateBudgetClass, type RequestBudgetDecision } from './request-budget.js';
import { attemptCapability, authenticateBearer, budgetRejection, failedCredential, sendRejection } from './request-budget-gate.js';
import { createHash, randomUUID } from 'node:crypto';
import { config } from './config.js';
import { awaitDiscovery, tokenVerifier, type AuthenticatedSubject, type VerifyToken } from './auth.js';
import { PostgresIdentityStore, type IdentityStore } from './identity.js';
import { logoutVerifier, SessionRevocations } from './logout.js';
import { OrganizationError, OrganizationStore, validId } from './organizations.js';
import { OrganizationWorkspaceStore } from './organization-workspace.js';
import { OrganizationUnitStore } from './organization-units.js';
import { UnitAppRuleStore } from './unit-app-rules.js';
import { membershipsContract, membershipsContractHeader, parseOrganizationCreateBody,
  parseOrganizationProfileBody } from './organization-profile.js';
import { ApplicationError, ApplicationStore, ClientRegistryUnavailable } from './applications.js';
import { peerSessionContract, peerSessionContracts, PeerSessions, PeerSessionError } from './peer-sessions.js';
import { OperatorError, OperatorStore } from './operators.js';
import { OperatorWaitingStore } from './operator-waiting.js';
import { assertOperatorAssurance, operatorAssuranceCapability } from './operator-assurance.js';
import { ApplicationReviewStore } from './application-reviews.js';
import { PersonEmailLookupStore } from './person-email-lookup.js';
import { PersonControlStore } from './person-controls.js';
import { ApplicationLifecycleStore } from './application-lifecycle.js';
import { ActivationJobStore } from './activation-jobs.js';
import { ApplicationSuspensionStore } from './application-suspension.js';
import { SessionInspectionStore } from './session-inspection.js';
import { DirectoryVisibility } from './directory-visibility.js';
import { OrganizationDirectoryStore } from './organization-directory.js';
import { OrganizationInspectionStore } from './organization-inspection.js';
import { AccountSessionsStore } from './account-sessions.js';
import { AccountConnectionsStore } from './account-connections.js';
import { AccountResponsibilitiesStore } from './account-responsibilities.js';
import { OrganizationChoiceStore } from './organization-choices.js';
import { AccountExportStore, accountExportFilename } from './account-export.js';
import { AccountDeletionStore, AdminDeletionRequestsStore } from './account-deletion.js';
import { AccountRecoveryStore, AdminRecoveryRequestsStore, PublicRecoveryStore } from './account-recovery.js';
import { AccountDevicesStore } from './account-devices.js';
import { accountSessionQuery } from './account-session-query.js';
import { ApplicationLaunchStore } from './application-launch.js';
import { ApplicationTransferStore } from './application-transfers.js';
import { OrganizationInstallationStore } from './organization-installations.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { OrganizationAccessCheck } from './organization-access.js';
import { AccessRequestStore } from './access-requests.js';
import { AccessReportStore } from './access-report.js';
import { AccessReviewScheduler } from './access-review-scheduler.js';
import { AccessReviewStore } from './access-reviews.js';
import { JobRuleStore } from './job-rules.js';
import { RuleRenewalScheduler, RuleRenewalStore } from './rule-renewals.js';
import { OrganizationNoticeStore } from './organization-notices.js';
import { ExternalParticipantStore } from './external-participants.js';
import { DelegationStore } from './delegations.js';
import { CompanyAppsPage } from './company-apps.js';
import { ApplicationLogoStore } from './application-logo.js';
import { AuditToolsStore, auditCsvFilename } from './audit-tools.js';
import { ApplicationGrantsStore, applicationGrantsCsvFilename } from './application-grants.js';
import { parseAdminDirectoryQuery } from './admin-directory-query.js';
import { ApplicationReadinessStore } from './application-readiness.js';
import { PersonRelationshipsStore } from './person-relationships.js';
import { OperatorAccessDirectoryStore } from './operator-access-directory.js';
import { AccountApplicationAccessStore } from './account-application-access.js';
import { InvitationLinksStore } from './invitation-links.js';
import { EmailInvitationStore } from './email-invitations.js';
import { AdminStaffImportStore, StaffImportStore, staffImportSettings } from './staff-import.js';
import { StaffDirectory, staffImportHandler } from './staff-import-scim.js';
import { OrganizationMemberNamesStore, parseMemberName } from './organization-member-names.js';
import { OrganizationContactsStore } from './organization-contacts.js';
import { BillingStore } from './billing.js';
import { TestApplicationStore } from './test-applications.js';
import { OrganizationDepartureStore } from './organization-departures.js';
import { MemberChangesStore, parseMemberChangeQuery } from './member-changes.js';
import { InvitationReportsStore } from './invitation-reports.js';
import { parseInviterName } from './inviter-name.js';
import { OwnedApplicationPageStore } from './owned-application-page.js';
import { OwnerApplicationProgressStore } from './owner-application-progress.js';
import { OperatorApprovalStore } from './second-person.js';
import { PlatformRoleStore } from './platform-roles.js';
import { PlatformDirectoryStore } from './platform-directory.js';
import { PlatformAiStore } from './platform-ai.js';
import { PlatformRegistrationStore, registrationOpen } from './platform-registration.js';
import { ApplicationSignupStore, validSignupClientId } from './application-signup.js';
import { ApplicationDirectoryStore } from './application-directory.js';
import { ApplicationPictureStore } from './application-picture-store.js';
import type { PictureFile } from './application-pictures.js';
import { ApplicationInsightsStore } from './application-insights.js';
import { ApplicationConnectionStore, ConnectionSignals, type ConnectionSignal } from './application-connection.js';
import { ApplicationChangeStore } from './application-changes.js';
import { ApplicationKeyStore } from './application-keys.js';
import { AuthorityNoticeEndpointStore, startAuthorityNoticeDelivery } from './authority-notice-delivery.js';
import { ApplicationGroupStore } from './application-groups.js';
import { ApplicationSupportStore } from './application-support.js';
import { AdminMachineIdentityStore } from './machine-identities.js';
import { VerificationResultStore, verificationServiceId } from './verification-results.js';
import { OutsideAppStore } from './outside-apps.js';
import { outsideAppsEnabled, SharingPermissionStore } from './sharing-permissions.js';
import { MachineAppRequestStore } from './machine-app-permissions.js';
import { readAgentChange, requestAgentChange } from './agent-changes.js';
import { isMachinePass, issueMachinePass, machinePassEntry } from './machine-passes.js';
import { PlatformApplicationStore } from './platform-applications.js';
import { MachineSignInStore, machineClientId, machineEntry, machineTokenVerifier, type VerifiedMachine } from './machine-sign-in.js';
import { MarketInsightsStore } from './market-insights.js';
import { PersonAgentStore } from './person-agents.js';
import { SharingRecordStore } from './sharing-record.js';
import { standing } from './standing.js';
import { LegalLinksStore } from './legal-links.js';
import { PageSpeed, parseVisit } from './page-speed.js';
import { TermsAcceptanceStore, TermsVersionsStore } from './terms-acceptance.js';
import { AlertStatus, alertSettings } from './alert-status.js';

const settings = config();
const requestBudgets = new RequestBudgets(shareRequestBudget(loadRequestBudgetConfig()));
// Same limits, own counters: people browsing the public directory cannot use up
// the anonymous allowance of the capability document and the legal links.
const directoryBudgets = new RequestBudgets(shareRequestBudget(loadRequestBudgetConfig()));
// One page shows up to four pictures, so they are counted apart from the pages.
const pictureBudgets = new RequestBudgets(shareRequestBudget(loadRequestBudgetConfig()));
// Speed figures come from the website's own address, so they too are counted apart.
const speedBudgets = new RequestBudgets(shareRequestBudget(loadRequestBudgetConfig()));
const pool = createDatabasePool(settings.databaseUrl, event => console.error(JSON.stringify(event)));
const jwksUri = await awaitDiscovery(settings.issuer, {
  waitMs: (settings.discoveryWaitSeconds ?? 180) * 1000, log: event => console.error(JSON.stringify(event))
});
const applications = new ApplicationStore(pool, settings.allowedClients);
const platformApplications = new PlatformApplicationStore(pool, applications);
const verify = tokenVerifier(settings, jwksUri, clientId => applications.allowedClient(clientId));
const verifyLogout = logoutVerifier(settings.issuer, jwksUri, 'accesslobby-web');
const store = new PostgresIdentityStore(pool);
const revocations = new SessionRevocations(pool);
const peerSessions = new PeerSessions(pool, settings.issuer, client => applications.allowedClient(client), async (person, client) => {
  // The first-party account portal already serves every current eligible person;
  // an ordinary consumer grant must not become a prerequisite for its own access
  // management screens. Client registry/trust/status and person/session gates
  // remain enforced by the verifier and receipt store, including for this client.
  if (client === 'accesslobby-web') return true;
  try { await applications.entry(person, client); return true; }
  catch (error) { if (error instanceof ApplicationError && error.status === 403) return false; throw error; }
});
const organizations = new OrganizationStore(pool);
const organizationWorkspace = new OrganizationWorkspaceStore(organizations, staffImportSettings() !== null);
const organizationUnits = new OrganizationUnitStore(organizations);
const emailInvitations = new EmailInvitationStore(organizations);
const staffImportOn = staffImportSettings();
const staffImport = new StaffImportStore(organizations, staffImportOn);
const organizationContacts = new OrganizationContactsStore(organizations);
const organizationMemberNames = new OrganizationMemberNamesStore(organizations);
const memberChanges = new MemberChangesStore(organizations);
const departures = new OrganizationDepartureStore(organizations);
const testApplications = new TestApplicationStore(pool);
const unitAppRules = new UnitAppRuleStore(pool);
const operators = new OperatorStore(pool);
const adminStaffImport = new AdminStaffImportStore(pool, operators, staffImportOn);
const staffScim = staffImportHandler(staffImportOn && new StaffDirectory(pool, organizations, staffImportOn), staffImportOn, requestBudgets);
const applicationReviews = new ApplicationReviewStore(pool, operators);
const personControls = new PersonControlStore(pool, operators);
const personEmailLookup = new PersonEmailLookupStore(pool, operators);
const adminDeletionRequests = new AdminDeletionRequestsStore(pool, operators);
const invitationReports = new InvitationReportsStore(pool, operators);
const applicationLifecycle = new ApplicationLifecycleStore(pool);
const activationJobs = new ActivationJobStore(pool, operators);
const applicationSuspension = new ApplicationSuspensionStore(pool, operators);
const sessionInspection = new SessionInspectionStore(pool, operators);
const organizationDirectory = new OrganizationDirectoryStore(pool, organizations);
const directoryVisibility = new DirectoryVisibility(pool);
/** INS-003: the website says when a person opened the page. Its other reads, and robots, are not counted. */
const pageView = (req: any) => req.method === 'GET' && req.headers['x-accesslobby-page-view'] === '1' ? directoryVisibility : undefined;
const organizationInspection = new OrganizationInspectionStore(pool, operators);
const accountSessions = new AccountSessionsStore(pool);
const accountConnections = new AccountConnectionsStore(pool);
const accountResponsibilities = new AccountResponsibilitiesStore(pool);
const accountExport = new AccountExportStore(pool);
const accountDeletion = new AccountDeletionStore(pool);
const accountRecovery = new AccountRecoveryStore(pool);
const publicRecovery = new PublicRecoveryStore(pool);
const adminRecoveryRequests = new AdminRecoveryRequestsStore(pool, operators);
const accountDevices = new AccountDevicesStore(pool);
const applicationLaunch = new ApplicationLaunchStore(pool, operators);
const organizationChoices = new OrganizationChoiceStore(pool, applicationLaunch);
const applicationTransfers = new ApplicationTransferStore(pool);
const organizationInstallations = new OrganizationInstallationStore(pool);
const organizationAssignments = new OrganizationAssignmentStore(pool);
const organizationAccess = new OrganizationAccessCheck(pool);
const accessRequests = new AccessRequestStore(pool);
const accessReviews = new AccessReviewStore(pool);
const accessReport = new AccessReportStore(pool);
// AREV-002: reviews past their due date close, and scheduled reviews start, without anyone opening a page.
new AccessReviewScheduler(pool).start();
const ruleRenewals = new RuleRenewalStore(pool);
const organizationNotices = new OrganizationNoticeStore(pool);
new RuleRenewalScheduler(pool).start();
const jobRules = new JobRuleStore(pool);
const externalParticipants = new ExternalParticipantStore(pool);
const delegations = new DelegationStore(pool);
const companyApps = new CompanyAppsPage(pool);
const applicationLogo = new ApplicationLogoStore(pool, operators);
const auditTools = new AuditToolsStore(pool, operators);
const applicationGrants = new ApplicationGrantsStore(pool);
const applicationReadiness = new ApplicationReadinessStore(pool, operators);
const personRelationships = new PersonRelationshipsStore(pool, operators);
const operatorDirectory = new OperatorAccessDirectoryStore(pool);
const accountApplicationAccess = new AccountApplicationAccessStore(pool);
const invitationLinks = new InvitationLinksStore(pool);
const ownedApplicationPage = new OwnedApplicationPageStore(pool);
const ownerApplicationProgress = new OwnerApplicationProgressStore(pool);
const platformRoles = new PlatformRoleStore(pool);
const operatorApprovals = new OperatorApprovalStore(pool, operators);
const operatorWaiting = new OperatorWaitingStore(operators);
const platformRegistration = new PlatformRegistrationStore(pool, operators);
const applicationSignup = new ApplicationSignupStore(pool, operators);
const applicationInsights = new ApplicationInsightsStore(pool);
const applicationKeys = new ApplicationKeyStore(pool);
const applicationChanges = new ApplicationChangeStore(pool, operators);
const noticeEndpoints = new AuthorityNoticeEndpointStore(pool);
startAuthorityNoticeDelivery(pool);
const applicationSupport = new ApplicationSupportStore(pool);
const applicationGroups = new ApplicationGroupStore(pool);
const applicationConnection = new ApplicationConnectionStore(pool);
const connectionSignals = new ConnectionSignals(pool);
const machineIdentities = new MachineSignInStore(pool);
const machineApps = new MachineAppRequestStore(pool), personAgents = new PersonAgentStore(pool);
const sharingRecord = new SharingRecordStore(pool), marketInsights = new MarketInsightsStore(pool);
const sharingPermissions = new SharingPermissionStore(pool, operators);
const verificationResults = new VerificationResultStore(pool, verificationServiceId());
const companyChecks = new OutsideAppStore(pool, operators);
const verifyMachine = machineTokenVerifier(settings.issuer, jwksUri);
const adminMachineIdentities = new AdminMachineIdentityStore(pool, operators);
const legalLinks = new LegalLinksStore(pool, operators);
const pageSpeed = new PageSpeed(pool, operators);
const billing = new BillingStore(pool, operators, organizations);
const termsAcceptance = new TermsAcceptanceStore(pool);
const termsVersions = new TermsVersionsStore(pool, operators);
const applicationDirectory = new ApplicationDirectoryStore(pool, process.env.DESCRIPTION_WRITER_ENABLED === 'true');
const applicationPictures = new ApplicationPictureStore(pool, operators);
const platformDirectory = new PlatformDirectoryStore(pool, operators);
const platformAi = new PlatformAiStore(pool, operators);
const alerts = new AlertStatus(alertSettings(process.env, settings.issuer));
alerts.start();

@Controller()
class ApiController {
  /** The last minute's directory counts are written before the process ends. */
  async onApplicationShutdown() { await directoryVisibility.flush(); await pageSpeed.flush(); }

  constructor(@Inject('VERIFY') private readonly verifyToken: VerifyToken,
    @Inject('STORE') private readonly identities: IdentityStore) {}

  @Get('health/live')
  live() { return { status: 'ok', version: settings.version }; }

  @Get('health/ready')
  async ready(@Res() res: any) {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', version: settings.version }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  }

  /** Read by the scheduled uptime check. In-memory and coarse: no counts or causes. */
  @Get('health/alerts')
  alertState(@Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    return res.json(alerts.status());
  }

  @Get('v1/consumer-capabilities')
  capabilities(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, requestBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    return res.json({ contract: 'accesslobby.consumer-capabilities.v0.1', peerSessions: peerSessionContract,
      peerSessionVersions: peerSessionContracts });
  }

  /** The sign-in gateway asks this before any request that creates an account,
   * and the web app before offering one. Only success admits; a refusal, an
   * error or an unreachable API does not. Cached, so it cannot load the database. */
  // ADR 033: with client_id (the app that started sign-in), that app's own
  // sign-up must be open too. Any other client_id value is ignored, so the
  // AccessLobby switch alone decides; app entry still enforces membership.
  // PUBLIC_REGISTRATION_ENABLED=false (the realm's registration is off) closes
  // it for everyone first, so no app is told sign-up is open when it is not.
  @Get('v1/public/registration')
  async publicRegistration(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    const client = req.query?.client_id;
    try {
      const open = await registrationOpen(settings.publicRegistrationEnabled, platformRegistration,
        validSignupClientId(client) ? () => applicationSignup.admitsClient(client) : undefined);
      return res.status(open ? 204 : 403).end();
    } catch { return res.status(503).end(); }
  }

  /** SPD-001: one visit's speed, sent by the website without anything about the visitor. */
  @Post('v1/public/page-speed')
  addPageSpeed(@Req() req: any, @Res() res: any, @Body() body: any) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, speedBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    const visit = parseVisit(body);
    if (!visit) return res.status(400).json({ error: 'invalid_page_speed' });
    pageSpeed.add(visit);
    return res.status(204).end();
  }

  // Public, unauthenticated: where the privacy notice and terms are hosted.
  // Socket-charged like the capability document; first-party web caches it.
  @Get('v1/legal-links')
  async publicLegalLinks(@Req() req: any, @Res() res: any) {
    if (!this.acceptBudget(res, requestBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    try {
      const links = await legalLinks.public();
      res.setHeader('cache-control', 'public, max-age=60');
      return res.json(links);
    } catch {
      res.setHeader('cache-control', 'no-store');
      return res.status(503).json({ error: 'legal_links_unavailable', requestId: randomUUID() });
    }
  }

  /** DIR-001. Public, unauthenticated: only apps whose owner chose to be listed. */
  @Get('v1/public/applications/:clientId')
  publicApplication(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPublicDirectory(req, res, () => applicationDirectory.publishedApplication(clientId, false, pageView(req)));
  }
  @Get('v1/public/applications')
  publicApplications(@Req() req: any, @Res() res: any) {
    return this.withPublicDirectory(req, res, () => applicationDirectory.published(req.query));
  }

  /** DIR-004. Public, unauthenticated: one search across listed apps and organizations. */
  @Get('v1/public/directory')
  publicDirectory(@Req() req: any, @Res() res: any) {
    return this.withPublicDirectory(req, res, () => organizationDirectory.search(req.query, false, pageView(req)));
  }
  /** DIR-005. One picture of a listed app, under the same conditions as its page. */
  @Get('v1/public/directory/pictures/:pictureId')
  publicDirectoryPicture(@Req() req: any, @Res() res: any, @Param('pictureId') pictureId: string) {
    return this.withPublicDirectory(req, res, () => applicationPictures.published(pictureId), pictureBudgets, this.sendPicture(res));
  }
  @Get('v1/public/directory/organizations/:publicId')
  publicDirectoryOrganization(@Req() req: any, @Res() res: any, @Param('publicId') publicId: string) {
    return this.withPublicDirectory(req, res, () => organizationDirectory.published(publicId, false, pageView(req)));
  }

  @Get('v1/me')
  async me(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, async (id, requestId, actor) => {
      // ADR 032: remember which apps this person uses. Never blocks sign-in.
      try { await accountConnections.record(id, actor); }
      catch { console.warn(JSON.stringify({ event: 'account.connection_record_failed', requestId })); }
      // PPL-001: so an operator can find this account by its address. Never blocks sign-in either.
      try { await personEmailLookup.record(id, actor); }
      catch { console.warn(JSON.stringify({ event: 'person.email_lookup_record_failed', requestId })); }
      connectionSignals.accepted(actor.client, 'identity');
      return {
      contract: 'accesslobby.identity.v0.1', person: { id, status: 'active' }, requestId,
      // REC-001, REG-002: only the AccessLobby website learns this, for the person's own pages.
      ...(actor.client === 'accesslobby-web' ? await accountRecovery.websiteNotes(id) : {}),
      ...(['1', '2'].includes(req.headers['x-accesslobby-session-receipt']) ?
        { peerSession: await this.withSignal(actor.client, 'receipt', () => peerSessions.issue(actor, id, req.headers['x-accesslobby-session-receipt'] === '2')) } : {}),
      };
    });
  }

  @Post('v1/peer-sessions/status')
  peerSessionStatus(@Req() req: any, @Res() res: any) { return this.peerSession(req, res, false); }

  @Post('v1/peer-sessions/end')
  peerSessionEnd(@Req() req: any, @Res() res: any) { return this.peerSession(req, res, true); }

  @Post('v1/session/end')
  async endBrowserSession(@Req() req: any, @Res() res: any) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    if (Object.keys(req.body ?? {}).length) return res.status(401).json({ error: 'unauthorized', requestId });
    try {
      // A failed bearer is charged to the socket; a verified one only to its
      // person and client, so failures from a shared proxy socket cannot block
      // another person's sign-out.
      const authenticated = await authenticateBearer({ budgets: requestBudgets, verifyToken: this.verifyToken,
        isUnavailable: error => error instanceof ClientRegistryUnavailable, resolve: actor => this.identities.resolve(actor),
      }, { authorization: req.headers.authorization, serverRemoteAddress: req.socket?.remoteAddress, requireSession: true,
        unavailableError: 'session_service_unavailable',
        charge: subject => requestBudgets.decideVerified('auth-resolution', subject) });
      if (!authenticated.ok) return sendRejection(res, authenticated.rejection, requestId);
      const { actor, person } = authenticated;
      const event = 'self-end:' + createHash('sha256').update(JSON.stringify([actor.issuer, actor.client, actor.sid,
        // Typing the password again keeps the sid, so each sign-in time ends once.
        ...(actor.authTime === undefined ? [] : [actor.authTime])])).digest('hex');
      await revocations.revokeAuthenticated(actor, person.id, event);
      connectionSignals.accepted(actor.client, 'sign_out');
      return res.status(200).json({ contract: 'accesslobby.browser-session.v0.1', ended: true, requestId });
    } catch (error) {
      if (error instanceof RequestAuthenticationError) return res.status(error.status).json({ error: error.code, requestId });
      return res.status(503).json({ error: 'session_service_unavailable', requestId });
    }
  }

  /** DEV-002: note the outcome of one step for the app's managers, then pass it on unchanged. */
  private async withSignal<T>(client: string, signal: ConnectionSignal, work: () => Promise<T>): Promise<T> {
    try {
      const value = await work();
      connectionSignals.accepted(client, signal);
      return value;
    } catch (error) {
      if (error instanceof ApplicationError || error instanceof PeerSessionError) connectionSignals.refused(client, signal, error.code);
      throw error;
    }
  }

  private async peerSession(req: any, res: any, end: boolean) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    const match = /^PeerSession ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    const client = req.headers['x-accesslobby-client-id'];
    if (!match || typeof client !== 'string' || Object.keys(req.body ?? {}).length) {
      return res.status(401).json({ error: 'invalid_peer_session', requestId });
    }
    // An invalid receipt is charged to the socket; a matching receipt only to its
    // durable person and verified client, before any further policy work.
    const outcome = await attemptCapability(requestBudgets, req.socket?.remoteAddress,
      async (admit): Promise<object> => end ? peerSessions.end(match[1]!, client, admit) : peerSessions.status(match[1]!, client, admit,
        req.headers['x-accesslobby-session-activity'] === 'background'),
      error => error instanceof PeerSessionError && error.status === 401);
    if (outcome.ok) {
      connectionSignals.accepted(client, end ? 'sign_out' : 'session_check');
      return res.status(200).json({ ...outcome.value, requestId });
    }
    if ('rejection' in outcome) return sendRejection(res, outcome.rejection, requestId);
    const known = outcome.error instanceof PeerSessionError;
    return res.status(known ? (outcome.error as PeerSessionError).status : 503)
      .json({ error: known ? (outcome.error as PeerSessionError).code : 'session_service_unavailable', requestId });
  }

  private async withPerson(req: any, res: any,
    work: (id: string, requestId: string, actor: AuthenticatedSubject) => Promise<unknown>, firstParty = false,
    write?: (value: unknown) => unknown, budgetClass?: PrivateBudgetClass) {
    const requestId = typeof req.headers['x-request-id'] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(req.headers['x-request-id'])
      ? req.headers['x-request-id'] : randomUUID();
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    try {
      // Only a failed bearer, wrong client, ended session or suspended person is
      // charged to the socket-keyed auth-resolution class. A verified current
      // person is charged only to the private class below, never to a shared
      // proxy/BFF socket that unauthenticated callers can exhaust.
      const authenticated = await authenticateBearer({ budgets: requestBudgets, verifyToken: this.verifyToken,
        isUnavailable: error => error instanceof ClientRegistryUnavailable,
        isRevoked: (issuer, sid, authTime) => revocations.isRevoked(issuer, sid, authTime), resolve: actor => this.identities.resolve(actor),
        onRejected: error => console.warn(JSON.stringify({ event: 'identity.rejected', requestId, kind: error instanceof Error ? error.name : 'Error' })),
      }, { authorization: req.headers.authorization, serverRemoteAddress: req.socket?.remoteAddress, firstParty,
        charge: subject => requestBudgets.decidePrivate(budgetClass ?? (req.method === 'GET' ? 'private-read' : 'invitation-write'), subject) });
      if (!authenticated.ok) return sendRejection(res, authenticated.rejection, requestId);
      const { actor, person } = authenticated;
      const result = await work(person.id, requestId, actor);
      // Domain mutations check authority inside their own transactions. This
      // final bounded read also covers responses with later metadata enrichment.
      const responseDb = await pool.connect();
      try {
        await responseDb.query('BEGIN');
        await lockRequestAuthentication(responseDb, person.id, actor);
        await responseDb.query('COMMIT');
      } catch (error) { await responseDb.query('ROLLBACK'); throw error; }
      finally { responseDb.release(); }
      console.info(JSON.stringify({ event: 'identity.resolved', requestId, client: actor.client }));
      return write ? await write(result) : res.json(result);
    } catch (error) {
      if (error instanceof RequestAuthenticationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof OrganizationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof ApplicationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof PeerSessionError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof OperatorError) return res.status(error.status).json({ error: error.code, requestId });
      console.error(JSON.stringify({ event: 'identity.unavailable', requestId }));
      return res.status(503).json({ error: 'identity_unavailable', requestId });
    }
  }

  /** Every platform route uses this explicit wrapper. A path spelling or token
   * role cannot substitute for the current database grant and signed assurance. */
  private async withOperatorPerson(req: any, res: any,
    work: (id: string, requestId: string, actor: AuthenticatedSubject) => Promise<unknown>,
    write?: (value: unknown) => unknown, budgetClass?: PrivateBudgetClass) {
    return this.withPerson(req, res, async (id, requestId, actor) => {
      const before = await operators.access(id, actor);
      assertOperatorAssurance(actor, before.roles, settings.operatorMfaRequired);
      const result = await work(id, requestId, actor);
      const after = await operators.access(id, actor);
      assertOperatorAssurance(actor, after.roles, settings.operatorMfaRequired);
      return result;
    }, true, write, budgetClass);
  }

  /** Only a refused key is charged to the shared socket, so a flood cannot block someone who holds a real one. */
  private async withRecoveryKey(req: any, res: any, work: () => Promise<{ changed: boolean; request: { id: string } }>) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    try {
      const result = await work();
      if (result.changed) console.info(JSON.stringify({ event: 'account.recovery_requested', requestId, recoveryRequest: result.request.id }));
      return res.json({ ...result, requestId });
    } catch (error) {
      if (error instanceof OperatorError) {
        if (error.status !== 401) return res.status(error.status).json({ error: error.code, requestId });
        console.warn(JSON.stringify({ event: 'account.recovery_key_refused', requestId }));
        return sendRejection(res, failedCredential(requestBudgets, 'auth-resolution', req.socket?.remoteAddress, 401, error.code), requestId);
      }
      console.error(JSON.stringify({ event: 'account.recovery_unavailable', requestId }));
      return res.status(503).json({ error: 'recovery_unavailable', requestId });
    }
  }

  /** Never stored by shared caches, so taking a listing down shows at once. */
  private async withPublicDirectory<T>(req: any, res: any, work: () => Promise<T>, budgets = directoryBudgets, write: (value: T) => unknown = value => res.json(value)) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, budgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    try { return await write(await work()); }
    catch (error) {
      if (error instanceof ApplicationError || error instanceof OrganizationError) return res.status(error.status).json({ error: error.code });
      return res.status(503).json({ error: 'directory_unavailable', requestId: randomUUID() });
    }
  }

  /** Only ever the two picture types that were checked when the picture was added. */
  private sendPicture(res: any) {
    return (value: unknown) => {
      const { type, image } = value as PictureFile;
      res.setHeader('x-content-type-options', 'nosniff');
      return res.type(type).send(image);
    };
  }

  private acceptBudget(res: any, decision: RequestBudgetDecision, requestId?: string): boolean {
    if (decision.allowed) return true;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('retry-after', String(decision.retryAfterSeconds));
    res.status(decision.status).json({ error: decision.error, ...(requestId ? { requestId } : {}) });
    return false;
  }

  @Get('v1/account/sessions')
  accountSessionList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      const query = accountSessionQuery(req.query);
      return accountSessions.list(id, actor, query.after, query.filters);
    }, true);
  }

  @Post('v1/account/sessions/:handle/end')
  @HttpCode(200)
  endAccountSession(@Req() req: any, @Res() res: any, @Param('handle') handle: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountSessions.end(id, actor, handle, body), true);
  }

  @Get('v1/account/connections')
  accountConnectionList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      return accountConnections.connections(id, actor, req.query);
    }, true);
  }

  /** What the signed-in person looks after in AccessLobby, in one read. */
  @Get('v1/account/responsibilities')
  accountResponsibilityList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_account_responsibilities_query');
      return accountResponsibilities.responsibilities(id, actor);
    }, true);
  }

  /** "Download my data": the signed-in person's own AccessLobby record as a JSON file. */
  @Get('v1/account/export')
  accountDataExport(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_account_export_query');
      return accountExport.export(id, actor);
    }, true, value => {
      res.setHeader('content-disposition', `attachment; filename="${accountExportFilename}"`);
      res.setHeader('x-content-type-options', 'nosniff');
      return res.status(200).json(value);
    }, 'expensive-export');
  }

  /** DAT-001: the person's own AccessLobby account deletion request. */
  @Get('v1/account/deletion-request')
  accountDeletionStatus(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_deletion_request');
      return accountDeletion.status(id, actor);
    }, true);
  }

  @Post('v1/account/deletion-request')
  @HttpCode(200)
  accountDeletionRequest(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountDeletion.request(id, actor, body), true);
  }

  @Post('v1/account/deletion-request/cancel')
  @HttpCode(200)
  accountDeletionCancel(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountDeletion.cancel(id, actor, body), true);
  }

  /** LEG-003: the newest published terms, and which versions this person accepted. */
  @Get('v1/account/terms')
  accountTerms(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_terms_acceptance');
      return termsAcceptance.status(id, actor);
    }, true);
  }

  @Post('v1/account/terms')
  @HttpCode(200)
  acceptAccountTerms(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => termsAcceptance.accept(id, actor, body), true);
  }

  /** REC-001: the person's own recovery key and any request to recover their account. */
  @Get('v1/account/recovery')
  accountRecoveryStatus(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_recovery_query');
      return accountRecovery.status(id, actor);
    }, true);
  }

  @Post('v1/account/recovery/key')
  @HttpCode(200)
  accountRecoveryKeyCreate(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountRecovery.createKey(id, actor, body ?? {}), true);
  }

  @Post('v1/account/recovery/key/remove')
  @HttpCode(200)
  accountRecoveryKeyRemove(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountRecovery.removeKey(id, actor, body ?? {}), true);
  }

  @Post('v1/account/recovery/cancel')
  @HttpCode(200)
  accountRecoveryCancel(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountRecovery.cancel(id, actor, body), true);
  }

  // REC-001: signed out, so the recovery key in the body is the credential.
  @Post('v1/public/account-recovery')
  @HttpCode(200)
  publicRecoveryRequest(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withRecoveryKey(req, res, () => publicRecovery.request(body));
  }

  @Post('v1/public/account-recovery/status')
  @HttpCode(200)
  publicRecoveryStatus(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withRecoveryKey(req, res, () => publicRecovery.status(body));
  }

  @Post('v1/account/connections/:clientId/disconnect')
  @HttpCode(200)
  disconnectAccountConnection(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountConnections.disconnect(id, actor, clientId, body), true);
  }

  /** ORG-001: the one organization, or none, that a connected app may see. */
  @Get('v1/account/connections/:clientId/organization')
  organizationChoice(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_organization_choice');
      return organizationChoices.get(id, actor, clientId);
    }, true);
  }

  @Post('v1/account/connections/:clientId/organization')
  @HttpCode(200)
  chooseOrganization(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationChoices.choose(id, actor, clientId, body), true);
  }

  @Post('v1/account/devices/end-others')
  @HttpCode(200)
  endOtherDevices(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountDevices.endOthers(id, actor, body), true);
  }

  @Get('v1/account/security-events')
  accountSecurityHistory(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after')) throw new OperatorError(400, 'invalid_account_security_query');
      return accountSessions.history(id, actor, req.query.after);
    }, true);
  }

  @Get('v1/contexts')
  contexts(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.list(id, actor), true);
  }

  // Platform authority is separate from organizations, application ownership and
  // IAM realm roles. Reuse full bearer/person/session validation, then recheck
  // the live database role on every operator request.
  @Get('v1/admin/access')
  operatorAccess(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => ({ ...await operators.access(id, actor), ...operatorAssuranceCapability(settings.operatorMfaRequired) }));
  }

  @Get('v1/admin/people')
  operatorPeople(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => {
      await operators.require(id, 'read');
      const query = parseAdminDirectoryQuery(req.query, 'people');
      return operators.people(id, query.q, query.after, query.status, actor);
    });
  }

  /** PPL-001: the account that belongs to one whole email address, which stays out of the address and the log. */
  @Post('v1/admin/people/email-lookup')
  @HttpCode(200)
  operatorPersonByEmail(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personEmailLookup.find(id, body, actor));
  }

  @Get('v1/admin/operators')
  operatorDirectoryList(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => operatorDirectory.list(id, actor, req.query));
  }

  @Get('v1/admin/people/:personId')
  operatorPerson(@Req() req: any, @Res() res: any, @Param('personId') personId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personControls.detail(id, personId, actor));
  }

  @Get('v1/admin/people/:personId/relationships/memberships')
  operatorPersonMemberships(@Req() req: any, @Res() res: any, @Param('personId') personId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personRelationships.memberships(id, personId, req.query, actor));
  }

  @Get('v1/admin/people/:personId/relationships/applications')
  operatorPersonApplications(@Req() req: any, @Res() res: any, @Param('personId') personId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personRelationships.applications(id, personId, req.query, actor));
  }

  /** INV-002: invitations people reported. */
  @Get('v1/admin/invitation-reports')
  adminInvitationReports(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => invitationReports.list(id, req.query, actor));
  }

  @Post('v1/admin/invitation-reports/:reportId/decision')
  @HttpCode(200)
  closeInvitationReport(@Req() req: any, @Res() res: any, @Param('reportId') reportId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => invitationReports.close(id, reportId, body, actor));
  }

  @Get('v1/admin/deletion-requests')
  operatorDeletionRequests(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminDeletionRequests.list(id, req.query, actor));
  }

  @Post('v1/admin/deletion-requests/:requestId/decision')
  @HttpCode(200)
  operatorDeletionDecision(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminDeletionRequests.decide(id, requestId, body, actor));
  }

  @Get('v1/admin/recovery-requests')
  operatorRecoveryRequests(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminRecoveryRequests.list(id, req.query, actor));
  }

  @Post('v1/admin/recovery-requests/:requestId/decision')
  @HttpCode(200)
  operatorRecoveryDecision(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminRecoveryRequests.decide(id, requestId, body, actor));
  }

  /** DAT-002: confirm the private removal of each sign-in binding, or capture the current bindings. */
  @Post('v1/admin/deletion-requests/:requestId/fulfilment')
  @HttpCode(200)
  operatorDeletionFulfilment(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminDeletionRequests.fulfil(id, requestId, body, actor));
  }

  @Post('v1/admin/people/:personId/status')
  @HttpCode(200)
  operatorPersonStatus(@Req() req: any, @Res() res: any, @Param('personId') personId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personControls.change(id, personId, body, actor));
  }

  @Get('v1/admin/people/:personId/roles')
  operatorPersonRoleDetail(@Req() req: any, @Res() res: any, @Param('personId') personId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRoles.detail(id, personId, req.query, actor));
  }

  // ADR 031: governance actions always need native step-up (acr 2), even where
  // OPERATOR_MFA_REQUIRED is still false; the stores enforce it per request.
  @Post('v1/admin/people/:personId/roles')
  @HttpCode(200)
  operatorPersonRoles(@Req() req: any, @Res() res: any, @Param('personId') personId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRoles.change(id, personId, body, actor));
  }

  /** REC-001: how much waits in each operator queue, for the console's first page. */
  @Get('v1/admin/waiting')
  operatorWaitingSummary(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => operatorWaiting.summary(id, actor));
  }

  // ROL-002: approving is making the same change again; this only lists and turns down.
  @Get('v1/admin/approvals')
  operatorApprovalList(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => operatorApprovals.list(id, actor));
  }

  @Post('v1/admin/approvals/:approvalId/close')
  @HttpCode(200)
  operatorApprovalClose(@Req() req: any, @Res() res: any, @Param('approvalId') approvalId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => operatorApprovals.close(id, approvalId, body, actor));
  }

  // CHG-001: changes that owners of active apps asked for.
  @Get('v1/admin/application-changes')
  operatorApplicationChanges(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationChanges.list(id, actor));
  }

  @Post('v1/admin/application-changes/:changeId/decision')
  @HttpCode(200)
  decideApplicationChange(@Req() req: any, @Res() res: any, @Param('changeId') changeId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationChanges.decide(id, changeId, body, actor));
  }

  @Get('v1/admin/registration')
  operatorRegistration(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRegistration.detail(id, actor));
  }

  @Post('v1/admin/registration')
  @HttpCode(200)
  operatorRegistrationChange(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRegistration.change(id, body, actor));
  }

  // DIR-001: whether people can read the app directory without signing in.
  @Get('v1/admin/directory')
  operatorDirectory(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformDirectory.detail(id, actor));
  }

  @Post('v1/admin/directory')
  @HttpCode(200)
  operatorDirectoryChange(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformDirectory.change(id, body, actor));
  }

  // AIC-001: the AI switch, its monthly limit and spending, and the texts it writes.
  /** BILL-001: plans and invoices. Every route answers "not found" unless BILLING_ENABLED is `true`. */
  @Get('v1/organizations/:organizationId/billing')
  organizationBilling(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => billing.forOrganization(id, this.id(orgId), actor), true);
  }

  @Get('v1/admin/page-speed')
  operatorPageSpeed(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => pageSpeed.overview(id, actor));
  }

  @Get('v1/admin/billing')
  operatorBilling(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.overview(id, actor));
  }

  @Post('v1/admin/billing/plans')
  @HttpCode(200)
  operatorAddPlan(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.addPlan(id, body, actor));
  }

  @Post('v1/admin/billing/plans/:planId/retire')
  @HttpCode(200)
  operatorRetirePlan(@Req() req: any, @Res() res: any, @Param('planId') planId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.retirePlan(id, planId, body, actor));
  }

  @Put('v1/admin/billing/organizations/:organizationId/plan')
  operatorSetPlan(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.setPlan(id, orgId, body, actor));
  }

  @Post('v1/admin/billing/invoices')
  @HttpCode(200)
  operatorIssueInvoice(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.issue(id, body, actor));
  }

  @Post('v1/admin/billing/invoices/:invoiceId/settle')
  @HttpCode(200)
  operatorSettleInvoice(@Req() req: any, @Res() res: any, @Param('invoiceId') invoiceId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.settle(id, invoiceId, body, actor));
  }

  @Get('v1/admin/ai')
  operatorAi(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.detail(id, req.query, actor));
  }

  @Post('v1/admin/ai')
  @HttpCode(200)
  operatorAiChange(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.changeSetting(id, body, actor));
  }

  @Post('v1/admin/ai/descriptions/:applicationId/retry')
  @HttpCode(200)
  operatorAiDescriptionRetry(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.retry(id, appId, body, actor));
  }

  // ADR 033: app sign-up, for platform owners, admins and application operators. Changes need step-up.
  @Get('v1/admin/application-signups')
  operatorApplicationSignups(@Req() req: any, @Res() res: any, @Query('after') after?: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationSignup.operatorList(id, after, actor));
  }

  @Get('v1/admin/applications/:applicationId/signup')
  operatorApplicationSignup(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationSignup.operatorDetail(id, appId, actor));
  }

  @Post('v1/admin/applications/:applicationId/signup')
  @HttpCode(200)
  operatorApplicationSignupChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationSignup.operatorChange(id, appId, body, actor));
  }

  @Get('v1/admin/people/:personId/sessions')
  operatorPersonSessions(@Req() req: any, @Res() res: any, @Param('personId') personId: string, @Query('after') after?: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => sessionInspection.list(id, personId, after, actor));
  }

  @Post('v1/admin/people/:personId/sessions/:handle/end')
  @HttpCode(200)
  operatorEndPersonSession(@Req() req: any, @Res() res: any, @Param('personId') personId: string,
    @Param('handle') handle: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => sessionInspection.end(id, personId, handle, body, actor));
  }

  @Get('v1/admin/organizations')
  operatorOrganizations(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => {
      await operators.require(id, 'read');
      const query = parseAdminDirectoryQuery(req.query, 'organizations');
      return operators.organizations(id, query.q, query.after, query.status, actor);
    });
  }

  /** SCIM-001: the staff import switch for one organization. */
  @Get('v1/admin/organizations/:organizationId/staff-import')
  operatorStaffImport(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminStaffImport.detail(id, orgId, actor));
  }

  @Post('v1/admin/organizations/:organizationId/staff-import')
  @HttpCode(200)
  operatorStaffImportChange(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminStaffImport.change(id, orgId, body, actor));
  }

  @Get('v1/admin/organizations/:organizationId')
  operatorOrganizationDetail(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.detail(id, organizationId, actor));
  }

  /** DIR-004. Takes an organization's public listing down, or lets its owner choose again. */
  @Post('v1/admin/organizations/:organizationId/directory')
  @HttpCode(200)
  adminOrganizationDirectory(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationDirectory.moderate(id, organizationId, body, actor));
  }

  @Get('v1/admin/organizations/:organizationId/members')
  operatorOrganizationMembers(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.members(id, organizationId, req.query, actor));
  }

  @Get('v1/admin/organizations/:organizationId/invitations')
  operatorOrganizationInvitations(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Query('after') after?: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.invitations(id, organizationId, after, actor));
  }

  @Get('v1/admin/organizations/:organizationId/events')
  operatorOrganizationEvents(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Query('after') after?: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.events(id, organizationId, after, actor));
  }

  @Get('v1/admin/audit')
  operatorAudit(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => auditTools.list(id, req.query, actor));
  }

  @Get('v1/admin/audit/export')
  operatorAuditExport(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => auditTools.export(id, req.query, actor), value => {
      const result = value as Awaited<ReturnType<AuditToolsStore['export']>>;
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${auditCsvFilename}"`);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-accesslobby-export-count', String(result.count));
      res.setHeader('x-accesslobby-export-truncated', String(result.truncated));
      return res.status(200).send(result.csv);
    }, 'expensive-export');
  }

  @Get('v1/admin/applications/:applicationId/launch')
  operatorApplicationLaunch(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationLaunch.get(id, appId, actor));
  }

  @Post('v1/admin/applications/:applicationId/launch')
  @HttpCode(200)
  operatorSetApplicationLaunch(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationLaunch.set(id, appId, body, actor));
  }

  @Get('v1/admin/applications/:applicationId/logo')
  operatorApplicationLogo(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationLogo.get(id, appId, actor));
  }

  @Post('v1/admin/applications/:applicationId/logo')
  @HttpCode(200)
  operatorSetApplicationLogo(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationLogo.set(id, appId, body, actor));
  }

  /** DIR-005. Takes an app's directory pictures down, or allows them again. */
  @Get('v1/admin/applications/:applicationId/pictures')
  operatorApplicationPictures(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationPictures.inspect(id, appId, actor));
  }
  @Get('v1/admin/applications/:applicationId/pictures/:pictureId')
  operatorApplicationPicture(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('pictureId') pictureId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationPictures.inspectFile(id, appId, pictureId, actor), this.sendPicture(res));
  }
  @Post('v1/admin/applications/:applicationId/pictures')
  @HttpCode(200)
  operatorDecideApplicationPictures(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationPictures.decide(id, appId, body, actor));
  }

  /** Public branding for sign-in pages; says nothing about why an app has no logo. */
  @Get('v1/app-logos/:clientId')
  async publishedLogo(@Res() res: any, @Param('clientId') clientId: string) {
    res.setHeader('x-content-type-options', 'nosniff');
    try {
      const png = await applicationLogo.published(clientId);
      res.setHeader('cache-control', 'public, max-age=300');
      if (!png) return res.status(404).end();
      return res.type('image/png').send(png);
    } catch { res.setHeader('cache-control', 'no-store'); return res.status(503).end(); }
  }

  /** DEV-004. Public: where people get help with one app. Says nothing about why an app is not listed. */
  @Get('v1/app-support/:clientId')
  async publishedSupport(@Res() res: any, @Param('clientId') clientId: string) {
    try {
      const support = await applicationSupport.published(clientId);
      res.setHeader('cache-control', 'public, max-age=60');
      return support ? res.json(support) : res.status(404).json({ error: 'application_not_found' });
    } catch { res.setHeader('cache-control', 'no-store'); return res.status(503).json({ error: 'application_support_unavailable' }); }
  }

  @Get('v1/admin/applications')
  operatorApplications(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => {
      await operators.require(id, 'read');
      const query = parseAdminDirectoryQuery(req.query, 'applications');
      return applicationReviews.list(id, query.q, query.after, query.status, actor);
    });
  }

  @Get('v1/admin/applications/:applicationId')
  operatorApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationReviews.detail(id, appId, actor));
  }

  @Get('v1/admin/applications/:applicationId/readiness')
  operatorApplicationReadiness(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => {
      await operators.require(id, 'read');
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_admin_query');
      return applicationReadiness.detail(id, appId, actor);
    });
  }

  @Get('v1/admin/applications/:applicationId/suspension')
  operatorApplicationSuspension(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationSuspension.detail(id, appId, actor));
  }

  @Post('v1/admin/applications/:applicationId/suspension')
  @HttpCode(200)
  operatorSuspendApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationSuspension.suspend(id, appId, body, actor));
  }

  @Post('v1/admin/applications/:applicationId/review')
  @HttpCode(200)
  operatorReview(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => applicationReviews.record(id, appId, body, actor));
  }

  @Get('v1/admin/legal-links')
  operatorLegalLinks(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_admin_query');
      return legalLinks.detail(id, actor);
    });
  }

  @Post('v1/admin/legal-links')
  @HttpCode(200)
  operatorUpdateLegalLinks(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => legalLinks.update(id, body, actor));
  }

  @Get('v1/admin/terms-versions')
  operatorTermsVersions(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_admin_query');
      return termsVersions.list(id, actor);
    });
  }

  @Post('v1/admin/terms-versions')
  @HttpCode(200)
  operatorPublishTermsVersion(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => termsVersions.publish(id, body, actor));
  }

  @Get('v1/admin/activation-jobs')
  operatorActivationJobs(@Req() req: any, @Res() res: any, @Query() query?: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => activationJobs.list(id, query, actor));
  }

  @Get('v1/admin/activation-jobs/:jobId')
  operatorActivationJob(@Req() req: any, @Res() res: any, @Param('jobId') jobId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => activationJobs.detail(id, jobId, actor));
  }

  @Post('v1/admin/applications/:applicationId/activation-jobs')
  @HttpCode(202)
  operatorQueueActivation(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => activationJobs.enqueue(id, appId, body, actor));
  }

  // ADR 034: application operators turn automatic activation on (with step-up) or off.
  @Post('v1/admin/activation-automation')
  @HttpCode(200)
  operatorActivationAutomation(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => activationJobs.changeAutomation(id, body, actor));
  }

  @Post('v1/admin/activation-jobs/:jobId/retry')
  @HttpCode(202)
  operatorRetryActivation(@Req() req: any, @Res() res: any, @Param('jobId') jobId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => activationJobs.retry(id, jobId, body, actor));
  }

  @Get('v1/my-organizations')
  myOrganizations(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    return this.withPerson(req, res, async (id, requestId, actor) => {
      // v0.1 stays byte-identical. A peer opts in to the organisation profile
      // (ADR 023) explicitly; an unknown request fails closed, never downgrades.
      const contract = membershipsContract(req.headers[membershipsContractHeader]);
      if (contract === 'accesslobby.memberships.v0.3') {
        return { contract, person: { id }, ...await organizations.sharedOrganization(id, actor), requestId };
      }
      return contract === 'accesslobby.memberships.v0.1'
        ? { contract, person: { id }, organizations: await organizations.activeMemberships(id, actor), requestId }
        : { contract, person: { id }, organizations: await organizations.activeMemberships(id, actor, true), requestId };
    });
  }

  @Post('v1/applications')
  requestApplication(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.request(id, body, actor), true, undefined, 'app-registration-write');
  }

  /** TST-001: test apps, which work without a domain proof or a review and only on the maker's own computer. */
  @Get('v1/application-tests')
  testApplications(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => testApplications.list(id, actor), true);
  }

  @Post('v1/application-tests')
  createTestApplication(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => testApplications.create(id, body, actor), true, undefined, 'app-registration-write');
  }

  @Post('v1/application-tests/:applicationId/end')
  endTestApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => testApplications.end(id, this.id(appId), actor), true, undefined, 'app-registration-write');
  }

  @Get('v1/applications/mine')
  myApplications(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, async (id, _requestId, actor) => ({ contract: 'accesslobby.applications.v0.1',
      applications: await applications.mine(id, actor) }), true);
  }

  @Get('v1/applications/mine-page')
  myApplicationPage(@Req() req: any, @Res() res: any, @Query() query: Record<string, unknown>) {
    return this.withPerson(req, res, (id, _requestId, actor) => ownedApplicationPage.list(id, query, actor), true);
  }

  @Get('v1/applications/:applicationId/progress')
  myApplicationProgress(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => ownerApplicationProgress.detail(id, appId, actor), true);
  }

  /** INS-001: private totals for the app's own managers; never a person or an exact small number. */
  @Get('v1/applications/:applicationId/insights')
  myApplicationInsights(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_insights_query');
      return applicationInsights.detail(id, appId, actor);
    }, true);
  }

  /** INS-002: rounded totals of other owners' apps together, next to this app's own. */
  @Get('v1/applications/:applicationId/market')
  myMarketInsights(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_insights_query');
      return marketInsights.detail(id, appId, actor);
    }, true);
  }

  /** MID-003: services and agents of others that asked to use this app, and its managers' answers. */
  @Get('v1/applications/:applicationId/machine-access')
  applicationMachineAccess(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_machine_access_query');
      return machineApps.forApplication(id, actor, appId);
    }, true);
  }

  @Post('v1/applications/:applicationId/machine-access/:permissionId/answer')
  @HttpCode(200)
  applicationMachineAnswer(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('permissionId') permissionId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineApps.answer(id, actor, appId, permissionId, body), true);
  }

  /** DEV-002: when this app last used each part of the connection, for its managers. */
  @Get('v1/applications/:applicationId/connection')
  myApplicationConnection(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_connection_query');
      return applicationConnection.detail(id, appId, actor);
    }, true);
  }

  @Get('v1/applications/:applicationId/support')
  myApplicationSupport(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationSupport.detail(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/support')
  @HttpCode(200)
  setApplicationSupport(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationSupport.set(id, appId, actor, body), true);
  }

  // DEV-006: clients of one app shown together, labelled live or test.
  @Get('v1/application-groups')
  myApplicationGroups(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationGroups.list(id, actor), true);
  }

  @Post('v1/application-groups')
  @HttpCode(200)
  createApplicationGroup(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationGroups.create(id, actor, body), true);
  }

  @Post('v1/application-groups/:groupId')
  @HttpCode(200)
  renameApplicationGroup(@Req() req: any, @Res() res: any, @Param('groupId') groupId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationGroups.rename(id, groupId, actor, body), true);
  }

  @Post('v1/applications/:applicationId/group')
  @HttpCode(200)
  placeApplicationInGroup(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationGroups.place(id, appId, actor, body), true);
  }

  // DEV-003: the app's managers add, replace and remove its public keys.
  @Get('v1/applications/:applicationId/keys')
  myApplicationKeys(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_application_keys_query');
      return applicationKeys.detail(id, appId, actor);
    }, true);
  }

  @Get('v1/applications/:applicationId/authority-notices')
  myAuthorityNotices(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_notice_address_query');
      return noticeEndpoints.detail(id, appId, actor);
    });
  }

  @Post('v1/applications/:applicationId/authority-notices')
  @HttpCode(200)
  setAuthorityNoticeAddress(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => noticeEndpoints.set(id, appId, actor, body), true);
  }

  @Post('v1/applications/:applicationId/keys')
  @HttpCode(200)
  addApplicationKey(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationKeys.add(id, appId, actor, body), true);
  }

  @Post('v1/applications/:applicationId/keys/:keyId/remove')
  @HttpCode(200)
  removeApplicationKey(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('keyId') keyId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationKeys.remove(id, appId, actor, keyId, body), true);
  }

  @Post('v1/applications/:applicationId/key-requirement')
  @HttpCode(200)
  requireApplicationKey(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationKeys.require(id, appId, actor, body), true);
  }

  // CHG-001: an active app keeps its settings while its owner's change is proved, reviewed and switched.
  @Get('v1/applications/:applicationId/change')
  myApplicationChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationChanges.detail(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/change')
  @HttpCode(200)
  requestApplicationChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationChanges.request(id, appId, actor, body), true);
  }

  @Post('v1/applications/:applicationId/change/:changeId/proof')
  @HttpCode(200)
  proveApplicationChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('changeId') changeId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationChanges.prove(id, appId, actor, changeId, body), true);
  }

  @Post('v1/applications/:applicationId/change/:changeId/switch')
  @HttpCode(200)
  switchApplicationChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('changeId') changeId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationChanges.switch(id, appId, actor, changeId, body), true);
  }

  @Post('v1/applications/:applicationId/change/:changeId/withdraw')
  @HttpCode(200)
  withdrawApplicationChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('changeId') changeId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationChanges.withdraw(id, appId, actor, changeId, body), true);
  }

  // CNS-001: a person's choices about outside companies. Not found while AccessLobby is closed to them.
  private withSharing(req: any, res: any, work: (id: string, actor: AuthenticatedSubject) => Promise<unknown>) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (!outsideAppsEnabled()) throw new OperatorError(404, 'not_found');
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_sharing_query');
      return work(id, actor);
    }, true);
  }

  @Get('v1/sharing-permissions')
  sharingList(@Req() req: any, @Res() res: any) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.mine(id, actor));
  }

  @Get('v1/sharing-permissions/:applicationId/:purposeCode')
  sharingScreen(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Param('purposeCode') code: string) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.screen(id, actor, applicationId, code));
  }

  @Post('v1/sharing-permissions/:applicationId/:purposeCode')
  @HttpCode(200)
  sharingDecision(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Param('purposeCode') code: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.decide(id, actor, applicationId, code, body));
  }

  @Post('v1/sharing-permissions/:applicationId/:purposeCode/withdrawal')
  @HttpCode(200)
  sharingWithdrawal(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Param('purposeCode') code: string) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.withdraw(id, actor, applicationId, code));
  }

  // CNS-002: the company behind an outside app is checked, and so is what each of its apps asks for.
  private withCompanyReview(req: any, res: any, work: (actor: string, auth: AuthenticatedSubject) => Promise<unknown>) {
    return this.withOperatorPerson(req, res, (actor, _requestId, auth) => {
      if (!outsideAppsEnabled()) throw new OperatorError(404, 'not_found');
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_company_query');
      return work(actor, auth);
    });
  }

  @Get('v1/organizations/:organizationId/company-checks')
  companyCheck(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withSharing(req, res, (id, actor) => companyChecks.company(id, actor, organizationId));
  }

  @Post('v1/organizations/:organizationId/company-checks')
  submitCompanyCheck(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => companyChecks.submit(id, actor, organizationId, body));
  }

  /** CNS-004: the outside apps an organization uses, and whether they may ask its members for work details. */
  @Get('v1/organizations/:organizationId/outside-apps')
  organizationOutsideApps(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withSharing(req, res, (id, actor) => companyChecks.outsideApps(id, actor, organizationId));
  }

  @Post('v1/organizations/:organizationId/sharing-decisions')
  @HttpCode(200)
  organizationSharingDecision(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => companyChecks.decideForOrganization(id, actor, organizationId, body));
  }

  /** CNS-003: people who stopped sharing, by private ID, and what the company says it deleted. */
  @Get('v1/organizations/:organizationId/sharing-stops')
  sharingStops(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withSharing(req, res, (id, actor) => companyChecks.stops(id, actor, organizationId));
  }

  @Post('v1/organizations/:organizationId/sharing-stops/confirmation')
  @HttpCode(200)
  confirmSharingStops(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => companyChecks.confirmDeleted(id, actor, organizationId, body));
  }

  @Post('v1/applications/:applicationId/sharing-requests')
  proposeSharingRequest(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.propose(id, actor, applicationId, body));
  }

  @Get('v1/admin/company-checks')
  companyReviewQueue(@Req() req: any, @Res() res: any) {
    return this.withCompanyReview(req, res, (actor, auth) => companyChecks.queue(actor, auth));
  }

  @Post('v1/admin/company-checks/:checkId/decision')
  @HttpCode(200)
  reviewCompanyCheck(@Req() req: any, @Res() res: any, @Param('checkId') checkId: string, @Body() body: any) {
    return this.withCompanyReview(req, res, (actor, auth) => companyChecks.review(actor, checkId, body, auth));
  }

  @Post('v1/admin/sharing-requests/:requestId/decision')
  @HttpCode(200)
  reviewSharingRequest(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: any) {
    return this.withCompanyReview(req, res, (actor, auth) => sharingPermissions.review(actor, requestId, body, auth));
  }

  /** EXT-003: take a reviewed app in as an outside app, give it back, or open it. */
  @Post('v1/admin/outside-apps/:applicationId/decision')
  @HttpCode(200)
  decideOutsideApp(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Body() body: any) {
    return this.withCompanyReview(req, res, (actor, auth) => companyChecks.decideApp(actor, applicationId, body, auth));
  }

  // MID-001: services and AI agents, for the person or organization that owns them.
  @Get('v1/machine-identities')
  machineIdentityList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_machine_identity_query');
      return machineIdentities.identities(id, actor);
    }, true);
  }

  @Post('v1/machine-identities')
  machineIdentityCreate(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.create(id, actor, body), true, undefined, 'app-registration-write');
  }

  @Get('v1/machine-identities/:identityId')
  machineIdentityDetail(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.detail(id, actor, identityId), true);
  }

  @Post('v1/machine-identities/:identityId/stop')
  @HttpCode(200)
  machineIdentityStop(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.stop(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/responsible-person')
  @HttpCode(200)
  machineIdentityResponsible(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.takeResponsibility(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/key')
  @HttpCode(200)
  machineIdentityKey(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.setKey(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/app-requests')
  @HttpCode(200)
  machineAppRequest(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineApps.request(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/app-requests/:permissionId/end')
  @HttpCode(200)
  machineAppWithdraw(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Param('permissionId') permissionId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineApps.withdraw(id, actor, identityId, permissionId, body), true);
  }

  /** MID-004: what a person lets AI agents do for them. */
  @Get('v1/account/agents')
  personAgentList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_agent_query');
      return personAgents.overview(id, actor);
    }, true);
  }

  @Get('v1/account/agents/:agentId')
  personAgentDetail(@Req() req: any, @Res() res: any, @Param('agentId') agentId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => personAgents.agent(id, actor, agentId), true);
  }

  @Post('v1/account/agents/:agentId/permissions')
  @HttpCode(200)
  personAgentAllow(@Req() req: any, @Res() res: any, @Param('agentId') agentId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => personAgents.allow(id, actor, agentId, body), true);
  }

  @Post('v1/account/agent-permissions/:permissionId/stop')
  @HttpCode(200)
  personAgentStop(@Req() req: any, @Res() res: any, @Param('permissionId') permissionId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => personAgents.stop(id, actor, permissionId, body), true);
  }

  /** MID-005: the person's yes or no to one change an AI agent asked for. */
  @Post('v1/account/agent-changes/:changeId/answer')
  @HttpCode(200)
  personAgentChangeAnswer(@Req() req: any, @Res() res: any, @Param('changeId') changeId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => personAgents.answerChange(id, actor, changeId, body), true);
  }

  /** CNS-006: the person's own record of what they agreed to share with today's apps. */
  @Get('v1/account/sharing-record')
  personSharingRecord(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_sharing_record_query');
      return sharingRecord.record(id, actor);
    }, true);
  }

  /** MID-003: a signed-in service or agent gets a pass for one app. Never a person route. */
  @Post('v1/machine-passes')
  @HttpCode(200)
  machinePass(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => issueMachinePass(pool, machine, body));
  }

  /** MID-005: an AI agent asks the person before one change, and looks for the answer. Never a person route. */
  @Post('v1/machine-changes')
  @HttpCode(200)
  machineChangeRequest(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => requestAgentChange(pool, machine, body));
  }

  @Get('v1/machine-changes/:changeId')
  machineChangeRead(@Req() req: any, @Res() res: any, @Param('changeId') changeId: string) {
    return this.withMachine(req, res, machine => readAgentChange(pool, machine, changeId));
  }

  /** MID-002: an app asks what the service or agent holding this token or pass may do in it. Never a person route. */
  @Get('v1/machine-entry')
  machineEntry(@Req() req: any, @Res() res: any) {
    const clientId = () => {
      if (Object.keys(req.query).join() !== 'clientId') throw new OperatorError(400, 'invalid_machine_entry_query');
      return req.query.clientId;
    };
    return this.withMachine(req, res, machine => machineEntry(pool, machine, clientId()), pass => machinePassEntry(pool, pass, clientId()));
  }

  /** VER-001: ZeroTrust Verify sends the outcome of a check. Not found while no service is named in VERIFICATION_SERVICE_ID. */
  @Post('v1/verification-results')
  @HttpCode(200)
  verificationResult(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => verificationResults.record(machine, body), undefined, 'app-registration-write');
  }

  @Get('v1/account/verification')
  accountVerification(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => verificationResults.own(id, actor), true);
  }

  /** STD-001: an app's own service asks whether people and memberships it knows still stand. Never a person route. */
  @Post('v1/standing')
  @HttpCode(200)
  standing(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => standing(pool, machine, body));
  }

  /** PLT-001: a platform's own service asks for the sign-in of one new app, and follows it. Never a person route. */
  @Post('v1/platform-applications')
  @HttpCode(200)
  platformApplicationRequest(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => platformApplications.request(machine, body), undefined, 'app-registration-write');
  }

  @Get('v1/platform-applications/:clientId')
  platformApplication(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withMachine(req, res, machine => platformApplications.read(machine, clientId));
  }

  @Post('v1/platform-applications/:clientId/check-address')
  @HttpCode(200)
  platformApplicationAddress(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withMachine(req, res, machine => platformApplications.checkAddress(machine, clientId), undefined, 'app-registration-write');
  }

  /** The caller is a machine's own token, or a pass where the route takes one. A person's token is refused. */
  private async withMachine(req: any, res: any, work: (machine: VerifiedMachine) => Promise<unknown>, passWork?: (pass: string) => Promise<unknown>,
    budgetClass: PrivateBudgetClass = 'private-read') {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return sendRejection(res, { status: 401, error: 'unauthorized' }, requestId);
    const refused = (status: 401 | 403, error: string) => sendRejection(res, failedCredential(requestBudgets, 'auth-resolution', req.socket?.remoteAddress, status, error), requestId);
    try {
      if (passWork && isMachinePass(token)) {
        try { return res.json(await passWork(token)); }
        catch (error) {
          // An unknown pass names nobody, so it is charged to the caller's address.
          if (error instanceof OperatorError && error.status === 403) return refused(403, error.code);
          throw error;
        }
      }
      const machine = await verifyMachine(token).catch(() => null);
      if (!machine) return refused(401, 'unauthorized');
      const budget = requestBudgets.decidePrivate(budgetClass, { personId: machine.identityId, clientId: machineClientId(machine.identityId) });
      if (!budget.allowed) return sendRejection(res, budgetRejection(budget), requestId);
      return res.json(await work(machine));
    } catch (error) {
      if (error instanceof OperatorError) return res.status(error.status).json({ error: error.code, requestId });
      console.error(JSON.stringify({ event: 'machine_request.unavailable', requestId }));
      return res.status(503).json({ error: 'identity_unavailable', requestId });
    }
  }

  @Get('v1/admin/machine-identities')
  adminMachineIdentityList(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminMachineIdentities.list(id, req.query, actor));
  }

  @Post('v1/admin/machine-identities/:identityId/decision')
  @HttpCode(200)
  adminMachineIdentityDecision(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminMachineIdentities.decide(id, identityId, body, actor));
  }

  @Post('v1/admin/machine-identities/:identityId/stop')
  @HttpCode(200)
  adminMachineIdentityStop(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminMachineIdentities.stop(id, identityId, body, actor));
  }

  @Post('v1/applications/:applicationId/verify-origin')
  verifyApplicationOrigin(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.verifyOrigin(id, appId, actor), true);
  }

  /** DIR-001. The same directory for a signed-in person, also while it is closed to visitors. */
  @Get('v1/applications/directory')
  signedInDirectory(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, () => applicationDirectory.published(req.query, true), true);
  }

  @Get('v1/applications/directory/:clientId')
  signedInDirectoryApplication(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPerson(req, res, () => applicationDirectory.publishedApplication(clientId, true, pageView(req)), true);
  }

  /** DIR-004. The same combined directory for a signed-in person. */
  @Get('v1/directory')
  signedInCombinedDirectory(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, () => organizationDirectory.search(req.query, true, pageView(req)), true);
  }

  @Get('v1/directory/pictures/:pictureId')
  signedInDirectoryPicture(@Req() req: any, @Res() res: any, @Param('pictureId') pictureId: string) {
    return this.withPerson(req, res, () => applicationPictures.published(pictureId, true), true, this.sendPicture(res));
  }
  @Get('v1/directory/organizations/:publicId')
  signedInDirectoryOrganization(@Req() req: any, @Res() res: any, @Param('publicId') publicId: string) {
    return this.withPerson(req, res, () => organizationDirectory.published(publicId, true, pageView(req)), true);
  }

  @Get('v1/applications/visible')
  visibleApplications(@Req() req: any, @Res() res: any) {
    // The final response check precedes this fully fenced metadata transaction;
    // no later launch lookup can outlive the grant or current authentication.
    return this.withPerson(req, res, async (id, _requestId, actor) => ({ id, actor }), true, async value => {
      const { id, actor } = value as { id: string; actor: AuthenticatedSubject };
      return res.json({ contract: 'accesslobby.applications.v0.1', applications: await applications.visible(id, actor, true) });
    });
  }

  // ACCESS-001: an app asks whether the signed-in person may use one capability in its installation, now.
  @Post('v1/my-organization-access/check')
  @HttpCode(200)
  myOrganizationAccessCheck(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, requestId, actor) => organizationAccess.check(id, body, actor, requestId), false, undefined, 'private-read');
  }

  /** DIR-003. A person's own favourite; it grants nothing and only they can read it. */
  @Post('v1/applications/:applicationId/favourite')
  @HttpCode(200)
  favouriteApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.favourite(id, appId, body, actor), true);
  }

  @Get('v1/application-entry')
  applicationEntry(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, async (id, requestId, actor) => ({
      contract: 'accesslobby.app-entry.v0.1', ...await this.withSignal(actor.client, 'entry', () => applications.entry(id, actor.client, actor)), requestId,
    }));
  }

  // ADR 033: the app owner opens and closes sign-up for their own app.
  @Get('v1/applications/:applicationId/signup')
  ownerApplicationSignup(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationSignup.ownerDetail(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/signup')
  @HttpCode(200)
  ownerApplicationSignupChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationSignup.ownerChange(id, appId, body, actor), true);
  }

  // DIR-001: the app owner's description and public listing.
  @Get('v1/applications/:applicationId/listing')
  ownerApplicationListing(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.detail(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/long-description')
  @HttpCode(200)
  ownerApplicationLongDescription(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.changeLongDescription(id, appId, body, actor), true);
  }
  @Post('v1/applications/:applicationId/listing')
  @HttpCode(200)
  ownerApplicationListingChange(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.change(id, appId, body, actor), true);
  }

  // DIR-005: pictures on the app's directory page.
  @Post('v1/applications/:applicationId/pictures')
  @HttpCode(200)
  ownerAddApplicationPicture(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.addPicture(id, appId, body, actor), true);
  }
  @Get('v1/applications/:applicationId/pictures/:pictureId')
  ownerApplicationPicture(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('pictureId') pictureId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.pictureFile(id, appId, pictureId, actor), true, this.sendPicture(res));
  }
  @Delete('v1/applications/:applicationId/pictures/:pictureId')
  ownerRemoveApplicationPicture(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('pictureId') pictureId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationDirectory.removePicture(id, appId, pictureId, actor), true);
  }

  // OWN-002: hand a personal app to an organization, which accepts or declines.
  @Get('v1/applications/:applicationId/transfer')
  applicationTransfer(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.forApplication(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/transfer')
  requestApplicationTransfer(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.request(id, appId, body, actor), true);
  }

  @Post('v1/applications/:applicationId/transfer/cancel')
  @HttpCode(200)
  cancelApplicationTransfer(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.cancel(id, appId, actor), true);
  }

  @Get('v1/organizations/:organizationId/application-transfers')
  organizationApplicationTransfers(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.incoming(id, orgId, actor), true);
  }

  @Post('v1/application-transfers/:transferId/decision')
  @HttpCode(200)
  decideApplicationTransfer(@Req() req: any, @Res() res: any, @Param('transferId') transferId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.decide(id, transferId, body, actor), true);
  }

  // INST-001: a publisher organization offers its app; the customer organization confirms or declines.
  @Post('v1/applications/:applicationId/installations')
  offerInstallation(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.offer(id, appId, body, actor), true);
  }

  @Get('v1/applications/:applicationId/installations')
  applicationInstallations(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.forApplication(id, appId, actor), true);
  }

  @Get('v1/organizations/:organizationId/installations')
  organizationInstallationList(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.forOrganization(id, orgId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/confirmation')
  @HttpCode(200)
  decideInstallation(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.decide(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/end')
  @HttpCode(200)
  endInstallation(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.end(id, installationId, body, actor), true);
  }

  @Get('v1/organization-installations/:installationId/members/:personId/term')
  installationMemberTerm(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.currentTerm(id, installationId, personId, actor), true);
  }

  // ASSIGN-001: the customer's administrators give membership periods reasons to use a capability.
  @Get('v1/organization-installations/:installationId/assignments')
  installationAssignments(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationAssignments.list(id, installationId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/groups')
  createAssignmentGroup(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationAssignments.createGroup(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/groups/:groupId/membership')
  @HttpCode(200)
  changeAssignmentGroupMember(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('groupId') groupId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationAssignments.changeGroupMember(id, installationId, groupId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/assignments')
  addAssignmentReason(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationAssignments.addReason(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/assignments/:assignmentId/end')
  @HttpCode(200)
  endAssignmentReason(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('assignmentId') assignmentId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationAssignments.endReason(id, installationId, assignmentId, body, actor), true);
  }

  // AREQ-001: a member asks for a capability; an owner or administrator other than the asker decides.
  @Get('v1/organization-installations/:installationId/access-requests')
  installationAccessRequests(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessRequests.listForInstallation(id, installationId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-requests')
  requestInstallationAccess(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessRequests.request(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-requests/:requestId/decision')
  @HttpCode(200)
  decideInstallationAccess(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('requestId') requestId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessRequests.decide(id, installationId, requestId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-requests/:requestId/cancel')
  @HttpCode(200)
  cancelInstallationAccess(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('requestId') requestId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessRequests.cancel(id, installationId, requestId, actor), true);
  }

  // AREV-001: the customer's owners and administrators keep or end every open reason by a due date.
  @Get('v1/organization-installations/:installationId/access-reviews')
  installationAccessReviews(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.listReviews(id, installationId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-reviews')
  startInstallationAccessReview(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.start(id, installationId, body, actor), true);
  }

  @Get('v1/organization-installations/:installationId/access-reviews/:reviewId')
  installationAccessReview(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('reviewId') reviewId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.reviewDetail(id, installationId, reviewId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-reviews/:reviewId/items/:assignmentId/decision')
  @HttpCode(200)
  decideInstallationAccessReviewItem(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('reviewId') reviewId: string,
    @Param('assignmentId') assignmentId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.decideItem(id, installationId, reviewId, assignmentId, body, actor), true);
  }

  // AREV-002: start a review every N days by itself, or stop doing so.
  @Post('v1/organization-installations/:installationId/access-review-schedule')
  @HttpCode(200)
  setInstallationAccessReviewSchedule(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.setSchedule(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/access-review-schedule/end')
  @HttpCode(200)
  endInstallationAccessReviewSchedule(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReviews.endSchedule(id, installationId, actor), true);
  }

  // RPT-001: who has access across an organization, for its owners and administrators.
  @Get('v1/organizations/:organizationId/access-report')
  organizationAccessReport(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => accessReport.report(id, organizationId, actor), true);
  }

  // One read for an organization's Apps page: installations and the caller's own access and requests.
  @Get('v1/organizations/:organizationId/company-apps')
  organizationCompanyApps(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => companyApps.page(id, organizationId, actor), true);
  }

  // JOB-001: members' jobs, and onboarding rules by job in an installation.
  @Post('v1/organizations/:organizationId/members/:personId/job')
  @HttpCode(200)
  setMemberJob(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Param('personId') personId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => jobRules.setJob(id, organizationId, personId, body, actor), true);
  }

  @Get('v1/organizations/:organizationId/member-jobs')
  organizationMemberJobs(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => jobRules.listJobs(id, organizationId, actor), true);
  }

  @Get('v1/organization-installations/:installationId/job-rules')
  installationJobRules(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => jobRules.listRules(id, installationId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/job-rules')
  addInstallationJobRule(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => jobRules.addRule(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/job-rules/:ruleId/retire')
  @HttpCode(200)
  retireInstallationJobRule(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('ruleId') ruleId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => jobRules.retireRule(id, installationId, ruleId, actor), true);
  }

  // RENEW-001: renew by hand what a rule gives, before it ends.
  @Post('v1/organization-installations/:installationId/job-rules/:ruleId/renew')
  @HttpCode(200)
  renewInstallationJobRule(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('ruleId') ruleId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => ruleRenewals.renewJobRule(id, installationId, ruleId, actor), true);
  }

  // NOTE-001: what needs this person's attention in one organization.
  @Get('v1/organizations/:organizationId/notices')
  organizationNoticeList(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationNotices.notices(id, organizationId, actor), true);
  }

  // GUEST-001: guests and suppliers with a sponsor and an end date.
  @Get('v1/organizations/:organizationId/participants')
  organizationParticipants(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => externalParticipants.listParticipants(id, organizationId, actor), true);
  }

  @Post('v1/organizations/:organizationId/members/:personId/participation')
  @HttpCode(200)
  setMemberParticipation(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Param('personId') personId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => externalParticipants.setParticipation(id, organizationId, personId, body, actor), true);
  }

  // DLG-001: hand a capability to a colleague for up to 30 days, such as holiday cover.
  @Get('v1/organization-installations/:installationId/delegations')
  installationDelegations(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => delegations.listDelegations(id, installationId, actor), true);
  }

  @Post('v1/organization-installations/:installationId/delegations')
  addInstallationDelegation(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => delegations.delegate(id, installationId, body, actor), true);
  }

  @Post('v1/organization-installations/:installationId/delegations/:delegationId/end')
  @HttpCode(200)
  endInstallationDelegation(@Req() req: any, @Res() res: any, @Param('installationId') installationId: string, @Param('delegationId') delegationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => delegations.endDelegation(id, installationId, delegationId, actor), true);
  }

  @Get('v1/applications/:applicationId')
  ownerApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationLifecycle.detail(id, appId, actor), true);
  }

  @Patch('v1/applications/:applicationId')
  ownerEditApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationLifecycle.edit(id, appId, body, actor), true);
  }

  @Post('v1/applications/:applicationId/cancel')
  @HttpCode(200)
  ownerCancelApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationLifecycle.cancel(id, appId, body, actor), true);
  }

  @Post('v1/applications/:applicationId/resubmit')
  @HttpCode(200)
  ownerResubmitApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationLifecycle.resubmit(id, appId, body, actor), true);
  }

  @Post('v1/applications/:applicationId/grants')
  grantApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.grant(id, appId, body?.personId, body?.expiresAt, actor), true);
  }

  @Get('v1/applications/:applicationId/grants')
  applicationGrantList(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after')) throw new ApplicationError(400, 'invalid_grant_query');
      return applicationGrants.list(id, appId, req.query.after, actor);
    }, true);
  }

  @Get('v1/applications/:applicationId/grants/export')
  applicationGrantExport(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new ApplicationError(400, 'invalid_grant_export_query');
      return applicationGrants.export(id, appId, actor);
    }, true, value => {
      const result = value as Awaited<ReturnType<ApplicationGrantsStore['export']>>;
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${applicationGrantsCsvFilename}"`);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-accesslobby-export-count', String(result.count));
      res.setHeader('x-accesslobby-export-truncated', String(result.truncated));
      return res.status(200).send(result.csv);
    }, 'expensive-export');
  }

  @Get('v1/account/application-access')
  accountApplicationAccessList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after')) throw new OperatorError(400, 'invalid_account_application_access_query');
      return accountApplicationAccess.list(id, actor, req.query.after);
    }, true);
  }

  @Get('v1/invitations/:invitationId')
  invitationLink(@Req() req: any, @Res() res: any, @Param('invitationId') invitationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_invitation_query');
      return invitationLinks.get(id, actor, invitationId);
    }, true);
  }

  @Delete('v1/applications/:applicationId/grants/:personId')
  revokeApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.revoke(id, appId, personId, actor), true);
  }

  @Post('v1/organizations')
  createOrganization(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      const input = parseOrganizationCreateBody(body);
      return organizations.create(id, input.name, actor, input.profile, parseMemberName(body.memberName));
    }, true);
  }

  @Patch('v1/organizations/:organizationId/profile')
  updateOrganizationProfile(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) =>
      organizations.updateProfile(id, this.id(orgId), parseOrganizationProfileBody(body), actor), true);
  }

  // DIR-004: an owner's description of the organization and choice to be listed publicly.
  @Get('v1/organizations/:organizationId/listing')
  organizationListing(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationDirectory.detail(id, this.id(orgId), actor), true);
  }

  @Post('v1/organizations/:organizationId/listing')
  @HttpCode(200)
  changeOrganizationListing(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationDirectory.change(id, this.id(orgId), body, actor), true);
  }

  /** ORG-002: set, change or remove one contact. They are read with the overview. */
  @Put('v1/organizations/:organizationId/contacts/:kind')
  setOrganizationContact(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('kind') kind: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationContacts.set(id, this.id(orgId), kind, body, actor), true);
  }

  @Get('v1/organizations/:organizationId')
  organization(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.detail(id, this.id(orgId), actor), true);
  }

  @Get('v1/organizations/:organizationId/overview')
  organizationOverview(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OrganizationError(400, 'invalid_organization_query');
      return organizationWorkspace.overview(id, this.id(orgId), actor);
    }, true);
  }

  @Get('v1/organizations/:organizationId/members')
  organizationMembers(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationWorkspace.members(id, this.id(orgId), req.query, actor), true);
  }

  /** NAM-001: names for the person IDs a page already shows. */
  @Get('v1/organizations/:organizationId/member-names')
  organizationMemberNameList(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationMemberNames.names(id, this.id(orgId), req.query, actor), true);
  }

  /** NAM-001: the name this person shows to the organization. */
  @Put('v1/organizations/:organizationId/my-name')
  setOwnMemberName(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationMemberNames.setOwn(id, this.id(orgId), body, actor), true);
  }

  /** NAM-001: who sees the member list. Owners only. */
  @Put('v1/organizations/:organizationId/member-list')
  setMemberListVisibility(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationMemberNames.setVisibility(id, this.id(orgId), body, actor), true);
  }

  @Get('v1/organizations/:organizationId/invitations')
  organizationInvitations(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationWorkspace.invitations(id, this.id(orgId), req.query, actor), true);
  }

  @Post('v1/organizations/:organizationId/invitations')
  invite(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.invite(id, this.id(orgId), body?.personId, body?.role, actor,
      parseInviterName(body?.inviterName)), true);
  }

  @Post('v1/invitations/:invitationId/respond')
  respond(@Req() req: any, @Res() res: any, @Param('invitationId') invitationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => invitationLinks.respond(id, actor, invitationId, body), true);
  }

  @Post('v1/invitations/:invitationId/report')
  @HttpCode(200)
  reportInvitation(@Req() req: any, @Res() res: any, @Param('invitationId') invitationId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => invitationLinks.report(id, actor, invitationId, body), true);
  }

  @Delete('v1/organizations/:organizationId/invitations/:invitationId')
  revokeInvitation(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('invitationId') invitationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.revoke(id, this.id(orgId), this.id(invitationId), actor), true);
  }

  /** SCIM-001: a company's own staff directory. Owners only; 404 while switched off. */
  @Get('v1/organizations/:organizationId/staff-import')
  staffImportOverview(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => staffImport.overview(id, orgId, req.query, actor), true);
  }

  @Post('v1/organizations/:organizationId/staff-import/keys')
  createStaffKey(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => staffImport.createKey(id, orgId, body, actor), true);
  }

  @Delete('v1/organizations/:organizationId/staff-import/keys/:keyId')
  endStaffKey(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('keyId') keyId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => staffImport.endKey(id, orgId, keyId, actor), true);
  }

  @Post('v1/organizations/:organizationId/staff-import/people/:staffId/invite')
  @HttpCode(200)
  inviteStaffAgain(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('staffId') staffId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => staffImport.inviteAgain(id, orgId, staffId, actor), true);
  }

  /** The address a company's directory calls, with its own key instead of a person's sign-in. */
  @All('scim/v2/*path')
  staffDirectory(@Req() req: any, @Res() res: any) { return staffScim(req, res); }

  @Get('v1/organizations/:organizationId/email-invitations')
  organizationEmailInvitations(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => emailInvitations.list(id, this.id(orgId), req.query, actor), true);
  }

  @Post('v1/organizations/:organizationId/email-invitations')
  inviteByEmail(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => emailInvitations.create(id, this.id(orgId), body, actor), true);
  }

  /** INV-003: up to 50 addresses at once. */
  @Post('v1/organizations/:organizationId/email-invitations/batch')
  @HttpCode(200)
  inviteManyByEmail(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => emailInvitations.createMany(id, this.id(orgId), body, actor), true);
  }

  /** MBR-001: what removing people or changing their role would do. Writes nothing. */
  @Get('v1/organizations/:organizationId/member-changes')
  previewMemberChanges(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      const query = parseMemberChangeQuery(req.query);
      return memberChanges.preview(id, this.id(orgId), query.change, query.people, actor);
    }, true);
  }

  @Post('v1/organizations/:organizationId/member-changes')
  @HttpCode(200)
  applyMemberChanges(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => memberChanges.apply(id, this.id(orgId), body, actor), true);
  }

  /** LEAVE-001: who left, and for each app whether it is closed, waiting or cannot be confirmed. */
  @Get('v1/organizations/:organizationId/departures')
  organizationDepartures(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => departures.list(id, this.id(orgId), req.query, actor), true);
  }

  @Delete('v1/organizations/:organizationId/email-invitations/:invitationId')
  revokeEmailInvitation(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('invitationId') invitationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => emailInvitations.revoke(id, this.id(orgId), this.id(invitationId), actor), true);
  }

  @Patch('v1/organizations/:organizationId/members/:personId')
  updateMember(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('personId') personId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.changeRole(id, this.id(orgId), this.id(personId), body?.role, actor, body?.expectedRole), true);
  }

  @Delete('v1/organizations/:organizationId/members/:personId')
  removeMember(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.leaveOrRemove(id, this.id(orgId), this.id(personId), actor), true);
  }

  /** UNIT-001: branches, departments and teams. */
  @Get('v1/organizations/:organizationId/units')
  organizationUnitList(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OrganizationError(400, 'invalid_unit_query');
      return organizationUnits.list(id, this.id(orgId), actor);
    }, true);
  }

  @Post('v1/organizations/:organizationId/units')
  createOrganizationUnit(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationUnits.create(id, this.id(orgId), body, actor), true);
  }

  @Patch('v1/organizations/:organizationId/units/:unitId')
  updateOrganizationUnit(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationUnits.update(id, this.id(orgId), this.id(unitId), body, actor), true);
  }

  @Post('v1/organizations/:organizationId/units/:unitId/close')
  @HttpCode(200)
  closeOrganizationUnit(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationUnits.close(id, this.id(orgId), this.id(unitId), body, actor), true);
  }

  @Get('v1/organizations/:organizationId/units/:unitId/people')
  organizationUnitPeople(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationUnits.people(id, this.id(orgId), this.id(unitId), req.query, actor), true);
  }

  @Post('v1/organizations/:organizationId/units/:unitId/people')
  @HttpCode(200)
  changeOrganizationUnitPeople(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationUnits.changeMembers(id, this.id(orgId), this.id(unitId), body, actor), true);
  }

  // UNIT-002: give an installed app to everyone in a branch, department or team.
  @Get('v1/organizations/:organizationId/units/:unitId/app-rules')
  organizationUnitAppRules(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => unitAppRules.listForUnit(id, orgId, unitId, actor), true);
  }

  @Post('v1/organizations/:organizationId/units/:unitId/app-rules')
  addOrganizationUnitAppRule(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => unitAppRules.addToUnit(id, orgId, unitId, body, actor), true);
  }

  @Post('v1/organizations/:organizationId/units/:unitId/app-rules/:ruleId/retire')
  @HttpCode(200)
  retireOrganizationUnitAppRule(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Param('ruleId') ruleId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => unitAppRules.retireFromUnit(id, orgId, unitId, ruleId, actor), true);
  }

  @Post('v1/organizations/:organizationId/units/:unitId/app-rules/:ruleId/renew')
  @HttpCode(200)
  renewOrganizationUnitAppRule(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('unitId') unitId: string, @Param('ruleId') ruleId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => ruleRenewals.renewUnitRule(id, orgId, unitId, ruleId, actor), true);
  }

  private id(value: string) {
    if (!validId(value)) throw new OrganizationError(400, 'invalid_id');
    return value;
  }

  private response(value: unknown) {
    if (value !== 'accept' && value !== 'decline') throw new OrganizationError(400, 'invalid_decision');
    return value === 'accept';
  }

  @Post('v1/backchannel-logout')
  async backchannel(@Req() req: any, @Res() res: any) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return res.status(415).send('Expected form data');
    }
    const token = req.body?.logout_token;
    if (typeof token !== 'string' || token.length > 16384) return res.status(400).send('Invalid logout token');
    let logout;
    try { logout = await verifyLogout(token); }
    catch { return res.status(400).send('Invalid logout token'); }
    try {
      if (!await revocations.revoke(settings.issuer, logout.sid, logout.jti)) return res.status(400).send('Replay rejected');
      return res.status(200).send('OK');
    } catch { return res.status(503).send('Session service unavailable'); }
  }
}

@Module({ controllers: [ApiController], providers: [
  { provide: 'VERIFY', useValue: verify }, { provide: 'STORE', useValue: store }
] })
class AppModule {}

const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
// Do not announce the framework, and give every response (JSON, CSV, PNG and
// errors alike) headers that stop browsers sniffing, framing or rendering it as a page.
app.disable('x-powered-by');
app.use((req: any, res: any, next: () => void) => {
  // Server failures and slow requests leave one line with the route template
  // (never the raw path, query, headers or body), so incidents can be found.
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const milliseconds = Number((process.hrtime.bigint() - started) / 1_000_000n);
    if (res.statusCode < 500 && milliseconds < 1000) return;
    const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
    // The uptime check already watches readiness.
    if (res.statusCode >= 500 && !route.endsWith('health/ready')) alerts.recordServerError();
    console.warn(JSON.stringify({ event: res.statusCode >= 500 ? 'http.server_error' : 'http.slow_request',
      method: req.method, route, status: res.statusCode, milliseconds }));
  });
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('strict-transport-security', 'max-age=31536000');
  res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  next();
});
// Stage A has no external preview, even if a stale environment flag is supplied.
app.use('/v1/preview', (_req: any, res: any) => {
  res.setHeader('cache-control', 'no-store');
  return res.status(404).json({ error: 'not_found' });
});
// An app logo of up to 256 KB arrives as base64 inside JSON.
// Staff directories send SCIM's own JSON type (SCIM-001).
app.useBodyParser('json', { limit: '400kb', type: ['application/json', 'application/scim+json'] });
app.enableShutdownHooks();
directoryVisibility.start();
pageSpeed.start();
await app.listen(settings.port, '0.0.0.0');
