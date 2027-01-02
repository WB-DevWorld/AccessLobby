import contract from './peer-openapi.json';
import { dnsWait } from './dns-wait';

/**
 * The public developer documentation (DEV-001). The endpoint reference is read
 * from the OpenAPI description, so the page and the file cannot disagree. A copy
 * of docs/peers/openapi.json lives beside this file because the website's image
 * is built from apps/web alone; infra/scripts/test_peer_openapi.py keeps them equal.
 */
export const developerPages = [
  { href: '/developers', label: 'Overview' },
  { href: '/developers/connect', label: 'Connect your app' },
  { href: '/developers/kits', label: 'Node.js kit' },
  { href: '/developers/kits/php', label: 'PHP kit' },
  { href: '/developers/kits/python', label: 'Python kit' },
  { href: '/developers/wordpress', label: 'WordPress' },
  { href: '/developers/services', label: 'Services and agents' },
  { href: '/developers/organizations', label: 'Businesses and teams' },
  { href: '/developers/moving', label: 'Move your users in' },
  { href: '/developers/outages', label: 'Outages' },
  { href: '/developers/api', label: 'API and errors' },
] as const;

/** Addresses an app needs. Not secret: every sign-in shows them. */
export const developerEnvironments = [
  { name: 'Staging', purpose: 'For building and testing, with test accounts.', web: 'https://staging.accesslobby.com',
    issuer: 'https://stagingiam.accesslobby.com/realms/accesslobby-first-party', api: 'https://stagingapi.accesslobby.com' },
  { name: 'Production', purpose: 'For real people. Register again here; a staging registration does not carry over.', web: 'https://app.accesslobby.com',
    issuer: 'https://accounts.accesslobby.com/realms/accesslobby-first-party', api: 'https://api.accesslobby.com' },
] as const;

/** Makes the pair an app proves itself with (DEV-003). The private half stays on the app's server. */
export const keyPairCommand = `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out accesslobby-private.pem
openssl pkey -in accesslobby-private.pem -pubout -out accesslobby-public.pem`;

export type ErrorHelp = { meaning: string; action: string };
/** One entry for every code the description lists; developer-docs.test.ts fails on a missing or unused one. */
export const errorHelp: Record<string, ErrorHelp> = {
  unauthorized: { meaning: 'The token is missing, malformed, expired, or made for another app or service.',
    action: 'Do not retry with the same token. At sign-in, refuse entry. Later, end your session and sign the person in again.' },
  session_ended: { meaning: 'The sign-in behind this token has ended: signed out, replaced, or your app stopped being active.',
    action: 'End your session and ask the person to sign in. If a new sign-in gets this straight away, send prompt=login once.' },
  missing_session: { meaning: 'The access token has no sid claim.', action: 'Treat it as an ended session and sign the person in again.' },
  invalid_peer_session: { meaning: 'The receipt is unknown, removed or belongs to another app. At sign-in: this person or app is not admitted.',
    action: 'End that local session. At sign-in, show “no access” and never retry without the receipt header.' },
  session_receipt_unavailable: { meaning: 'No receipt can be made for this token, for example because it has no sid.',
    action: 'A setup fault in your app. Refuse the sign-in and show the request ID.' },
  session_receipt_limit: { meaning: 'This browser sign-in already has 64 live receipts for your app.',
    action: 'Usually a retry loop. Stop asking for receipts and let the person try again later.' },
  unsupported_memberships_contract: { meaning: 'The memberships header names a version that does not exist.',
    action: 'Send accesslobby.memberships.v0.2 exactly, or leave the header out.' },
  identity_suspended: { meaning: 'This person’s AccessLobby account is suspended.',
    action: 'Refuse entry, end their sessions and hide their public content while it lasts.' },
  invalid_access_check: { meaning: 'The company access check needs exactly installationId, capability and, if you have it, expectedTermId.',
    action: 'Fix the request. Do not retry it unchanged.' },
  application_entry_required: { meaning: 'The person has not entered your app yet. The company access check never admits anyone.',
    action: 'Run the entry check first, then ask again.' },
  not_a_current_member: { meaning: 'The person is not a current member of the company that uses this installation.',
    action: 'Refuse the change and show none of that company’s data.' },
  participation_ended: { meaning: 'The person was the company’s guest or supplier, and their end date has passed.',
    action: 'Refuse the change and say their access to this company has ended.' },
  capability_not_assigned: { meaning: 'The person may not do this in this company’s workspace now.',
    action: 'Refuse the change. Say the company’s owners and administrators decide who may do what.' },
  installation_not_found: { meaning: 'This is not your app’s confirmed installation for an active company, or it has ended.',
    action: 'Refuse the change, and check the installation ID you stored when the company confirmed.' },
  term_changed: { meaning: 'The person left the company and joined again since you stored their membership period.',
    action: 'Treat them as new to that company: drop what you kept from before, then ask again without expectedTermId.' },
  application_entry_denied: { meaning: 'Your app needs an entry grant and this person has no current one.',
    action: 'Say they do not have access yet, and link to /apps/enter/your-client-id on the AccessLobby website, where they can ask. Create no account.' },
  application_signup_closed: { meaning: 'Sign-up for your app is closed and this person has never entered it.',
    action: 'Say the app is not taking new members. Create no account.' },
  application_unavailable: { meaning: 'Your app is not active in AccessLobby.', action: 'Refuse entry and check your app in developer tools.' },
  invalid_machine_pass: { meaning: 'The request for a pass is malformed.', action: 'Send clientId, permissionId only when an agent acts for a person, and changeId only for a change that person allowed.' },
  invalid_agent_change: { meaning: 'The question to the person is malformed.', action: 'Send clientId, permissionId and a summary of 10 to 300 characters on one line.' },
  agent_change_not_needed: { meaning: 'This person did not ask to be asked before changes.', action: 'Use the pass as it is. It says what the agent may do.' },
  agent_change_limit: { meaning: 'The person already has 5 open questions from this agent, or got 50 in a day.', action: 'Wait for answers. Never split one change into many questions.' },
  invalid_machine_entry_query: { meaning: 'The question does not name exactly one app.', action: 'Send your own client ID as clientId and nothing else.' },
  machine_access_denied: { meaning: 'This service or agent may not do this now. The reason is never given.',
    action: 'As the app: refuse the request. As the service: ask for a new pass once, then check its page in developer tools.' },
  invalid_standing_query: { meaning: 'The list is empty, longer than 100, or holds something that is not an ID.', action: 'Send 1 to 100 questions at a time.' },
  invalid_platform_application: { meaning: 'A field is missing or unknown.', action: 'Send exactly the fields in this list. The organization comes from your service.' },
  invalid_client_id: { meaning: 'The client ID is empty, too long, reserved or has other characters.', action: 'Use up to 80 lower-case letters, numbers, hyphens or underscores.' },
  invalid_application_name: { meaning: 'The name is shorter than 2 or longer than 120 characters.', action: 'Send the name people know the shop by.' },
  invalid_application_description: { meaning: 'The description is not one line of 10 to 280 characters.', action: 'Shorten it, or leave it out.' },
  invalid_application_url: { meaning: 'An address is not exact https, or has a query or a fragment.', action: 'Send the complete address your app really uses.' },
  application_origin_mismatch: { meaning: 'The addresses are not on one host.', action: 'Use the same https host for all of them.' },
  invalid_visibility: { meaning: 'Visibility is neither discoverable nor hidden.', action: 'Send hidden unless people should find the shop in their app list.' },
  invalid_admission: { meaning: 'The entry rule is unknown.', action: 'Send authenticated_open for a customer shop, or grant_required.' },
  client_id_taken: { meaning: 'That client ID is used, or you sent it earlier with other values.', action: 'Read your earlier request, or choose another client ID.' },
  platform_application_not_found: { meaning: 'No service of your organization asked for this app, or the app moved to another owner.', action: 'Check the client ID.' },
  origin_proof_missing: { meaning: 'The DNS record is not visible yet.', action: `Check its name and value. ${dnsWait} Try again every few minutes.` },
  public_domain_required: { meaning: 'The address is not a public https domain.', action: 'Register the shop with its real domain.' },
  application_verification_unavailable: { meaning: 'The request no longer waits for a proof.', action: 'Read its status.' },
  origin_verification_unavailable: { meaning: 'The DNS lookup did not answer.', action: 'Try again after a minute.' },
  too_many_application_requests: { meaning: '20 of your shops already wait.', action: 'Finish or cancel some of them first.' },
  request_budget_exceeded: { meaning: 'Too many requests in a short time.', action: 'Wait for the seconds in Retry-After. Never retry in a tight loop.' },
  identity_unavailable: { meaning: 'AccessLobby could not answer.', action: 'Refuse new sign-ins. Keep a checked session for less than 90 seconds.' },
  session_service_unavailable: { meaning: 'Session checks are unavailable.',
    action: 'Keep a checked session for less than 90 seconds. For sign-out, end your own session and say the shared one may still be open.' },
  legal_links_unavailable: { meaning: 'The legal links could not be read.', action: 'Link to /legal/privacy and /legal/terms on the AccessLobby website.' },
};

type Operation = { summary: string; description?: string; security?: Record<string, unknown>[]; responses: Record<string, { 'x-error-codes'?: string[] }> };
export type Endpoint = { id: string; method: string; path: string; summary: string; description: string;
  credential: 'Access token' | 'Session receipt' | 'Service token' | 'Pass, or service token' | 'None'; errors: { status: string; codes: string[] }[] };

function credential(security: Record<string, unknown>[]): Endpoint['credential'] {
  const names = security.flatMap(item => Object.keys(item));
  return names.includes('bearerAuth') ? 'Access token' : names.includes('peerSessionReceipt') ? 'Session receipt'
    : names.includes('machinePass') ? 'Pass, or service token' : names.includes('machineToken') ? 'Service token' : 'None';
}

export const endpoints: Endpoint[] = Object.entries(contract.paths as unknown as Record<string, Record<string, Operation>>)
  .flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({
    id: path.slice(1).replace(/[{}]/g, '').replaceAll('/', '-'), method: method.toUpperCase(), path, summary: operation.summary, description: operation.description ?? '',
    credential: credential(operation.security ?? (contract as { security?: Record<string, unknown>[] }).security ?? []),
    errors: Object.entries(operation.responses).flatMap(([status, response]) =>
      response['x-error-codes']?.length ? [{ status, codes: response['x-error-codes'] }] : []),
  })));

/** The description as served, naming the two real servers instead of a placeholder. */
export const publishedContract = { ...contract,
  servers: developerEnvironments.map(environment => ({ url: environment.api, description: environment.name })),
  externalDocs: { description: 'Developer documentation', url: `${developerEnvironments[1].web}/developers` } };
