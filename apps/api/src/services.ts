// The API's configuration, database pool and stores, created once at startup.
// Importing this module waits for the sign-in service's discovery document, so
// nothing can listen before token verification is ready.
import { createDatabasePool } from './database.js';
import { loadRequestBudgetConfig, RequestBudgets } from './request-budget.js';
import { config } from './config.js';
import { awaitDiscovery, tokenVerifier } from './auth.js';
import { PostgresIdentityStore } from './identity.js';
import { logoutVerifier, SessionRevocations } from './logout.js';
import { OrganizationStore } from './organizations.js';
import { OrganizationWorkspaceStore } from './organization-workspace.js';
import { ApplicationError, ApplicationStore } from './applications.js';
import { PeerSessions } from './peer-sessions.js';
import { OperatorStore } from './operators.js';
import { ApplicationReviewStore } from './application-reviews.js';
import { PersonControlStore } from './person-controls.js';
import { ApplicationLifecycleStore } from './application-lifecycle.js';
import { ActivationJobStore } from './activation-jobs.js';
import { ApplicationSuspensionStore } from './application-suspension.js';
import { SessionInspectionStore } from './session-inspection.js';
import { OrganizationInspectionStore } from './organization-inspection.js';
import { AccountSessionsStore } from './account-sessions.js';
import { AccountConnectionsStore } from './account-connections.js';
import { AccountExportStore } from './account-export.js';
import { AccountDeletionStore, AdminDeletionRequestsStore } from './account-deletion.js';
import { AccountDevicesStore } from './account-devices.js';
import { ApplicationLaunchStore } from './application-launch.js';
import { ApplicationLogoStore } from './application-logo.js';
import { AuditToolsStore } from './audit-tools.js';
import { ApplicationGrantsStore } from './application-grants.js';
import { ApplicationReadinessStore } from './application-readiness.js';
import { PersonRelationshipsStore } from './person-relationships.js';
import { OperatorAccessDirectoryStore } from './operator-access-directory.js';
import { AccountApplicationAccessStore } from './account-application-access.js';
import { InvitationLinksStore } from './invitation-links.js';
import { OwnedApplicationPageStore } from './owned-application-page.js';
import { OwnerApplicationProgressStore } from './owner-application-progress.js';
import { PlatformRoleStore } from './platform-roles.js';
import { PlatformRegistrationStore } from './platform-registration.js';
import { ApplicationSignupStore } from './application-signup.js';
import { LegalLinksStore } from './legal-links.js';

export const settings = config();
export const requestBudgets = new RequestBudgets(loadRequestBudgetConfig());
export const pool = createDatabasePool(settings.databaseUrl, event => console.error(JSON.stringify(event)));
const jwksUri = await awaitDiscovery(settings.issuer, {
  waitMs: (settings.discoveryWaitSeconds ?? 180) * 1000, log: event => console.error(JSON.stringify(event))
});
export const applications = new ApplicationStore(pool, settings.allowedClients);
export const verify = tokenVerifier(settings, jwksUri, clientId => applications.allowedClient(clientId));
export const verifyLogout = logoutVerifier(settings.issuer, jwksUri, 'accesslobby-web');
export const store = new PostgresIdentityStore(pool);
export const revocations = new SessionRevocations(pool);
export const peerSessions = new PeerSessions(pool, settings.issuer, client => applications.allowedClient(client), async (person, client) => {
  // The first-party account portal already serves every current eligible person;
  // an ordinary consumer grant must not become a prerequisite for its own access
  // management screens. Client registry/trust/status and person/session gates
  // remain enforced by the verifier and receipt store, including for this client.
  if (client === 'accesslobby-web') return true;
  try { await applications.entry(person, client); return true; }
  catch (error) { if (error instanceof ApplicationError && error.status === 403) return false; throw error; }
});
export const organizations = new OrganizationStore(pool);
export const organizationWorkspace = new OrganizationWorkspaceStore(organizations);
export const operators = new OperatorStore(pool);
export const applicationReviews = new ApplicationReviewStore(pool, operators);
export const personControls = new PersonControlStore(pool, operators);
export const adminDeletionRequests = new AdminDeletionRequestsStore(pool, operators);
export const applicationLifecycle = new ApplicationLifecycleStore(pool);
export const activationJobs = new ActivationJobStore(pool, operators);
export const applicationSuspension = new ApplicationSuspensionStore(pool, operators);
export const sessionInspection = new SessionInspectionStore(pool, operators);
export const organizationInspection = new OrganizationInspectionStore(pool, operators);
export const accountSessions = new AccountSessionsStore(pool);
export const accountConnections = new AccountConnectionsStore(pool);
export const accountExport = new AccountExportStore(pool);
export const accountDeletion = new AccountDeletionStore(pool);
export const accountDevices = new AccountDevicesStore(pool);
export const applicationLaunch = new ApplicationLaunchStore(pool, operators);
export const applicationLogo = new ApplicationLogoStore(pool, operators);
export const auditTools = new AuditToolsStore(pool, operators);
export const applicationGrants = new ApplicationGrantsStore(pool);
export const applicationReadiness = new ApplicationReadinessStore(pool, operators);
export const personRelationships = new PersonRelationshipsStore(pool, operators);
export const operatorDirectory = new OperatorAccessDirectoryStore(pool);
export const accountApplicationAccess = new AccountApplicationAccessStore(pool);
export const invitationLinks = new InvitationLinksStore(pool);
export const ownedApplicationPage = new OwnedApplicationPageStore(pool);
export const ownerApplicationProgress = new OwnerApplicationProgressStore(pool);
export const platformRoles = new PlatformRoleStore(pool);
export const platformRegistration = new PlatformRegistrationStore(pool, operators);
export const applicationSignup = new ApplicationSignupStore(pool, operators);
export const legalLinks = new LegalLinksStore(pool, operators);
