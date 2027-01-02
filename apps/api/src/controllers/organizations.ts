import { All, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { OrganizationError } from '../organizations.js';
import { membershipsContract, membershipsContractHeader, parseOrganizationCreateBody, parseOrganizationProfileBody } from '../organization-profile.js';
import { OperatorError } from '../operators.js';
import { parseMemberName } from '../organization-member-names.js';
import { parseMemberChangeQuery } from '../member-changes.js';
import { parseInviterName } from '../inviter-name.js';
import {
  organizations, organizationWorkspace, organizationUnits, emailInvitations, staffImport,
  organizationContacts, organizationMemberNames, memberChanges, departures, unitAppRules, ownerRequests, organizationLeaving,
  staffScim, organizationDirectory, applicationTransfers, applicationMoves, organizationInstallations, organizationAccess,
  accessReport, ruleRenewals, organizationNotices, organizationMerges, jobRules, externalParticipants,
  companyApps, invitationLinks, companyChecks, billing
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Organizations, their members and invitations, and a person's contexts. */
@Controller()
export class OrganizationsController extends RequestHandling {
  @Get('v1/contexts')
  contexts(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.list(id, actor), true);
  }

  /** ORG-003: answers a member while the organization is suspended too, when nothing else about it does. */
  @Get('v1/organizations/:organizationId/standing')
  organizationStanding(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.standing(id, this.id(orgId), actor), true);
  }

  // AIC-001: the AI switch, its monthly limit and spending, and the texts it writes.
  /** BILL-001: plans and invoices. Every route answers "not found" unless BILLING_ENABLED is `true`. */
  @Get('v1/organizations/:organizationId/billing')
  organizationBilling(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => billing.forOrganization(id, this.id(orgId), actor), true);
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

  // ACCESS-001: an app asks whether the signed-in person may use one capability in its installation, now.
  @Post('v1/my-organization-access/check')
  @HttpCode(200)
  myOrganizationAccessCheck(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, requestId, actor) => organizationAccess.check(id, body, actor, requestId), false, undefined, 'private-read');
  }

  @Get('v1/organizations/:organizationId/application-transfers')
  organizationApplicationTransfers(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.incoming(id, orgId, actor), true);
  }

  @Get('v1/organizations/:organizationId/application-moves')
  organizationApplicationMoves(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationMoves.forOrganization(id, orgId, actor), true);
  }

  @Get('v1/organizations/:organizationId/installations')
  organizationInstallationList(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationInstallations.forOrganization(id, orgId, actor), true);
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

  // NOTE-001: what needs this person's attention in one organization.
  @Get('v1/organizations/:organizationId/notices')
  organizationNoticeList(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationNotices.notices(id, organizationId, actor), true);
  }

  // MRG-001: a member is joining two accounts. Owners can stop it, or agree to the higher role.
  @Get('v1/organizations/:organizationId/account-merges')
  organizationAccountMerges(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationMerges.list(id, organizationId, actor), true);
  }

  @Post('v1/organizations/:organizationId/account-merges/:mergeId')
  @HttpCode(200)
  organizationAccountMergeDecision(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Param('mergeId') mergeId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationMerges.decide(id, organizationId, mergeId, body, actor), true);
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

  @Get('v1/invitations/:invitationId')
  invitationLink(@Req() req: any, @Res() res: any, @Param('invitationId') invitationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_invitation_query');
      return invitationLinks.get(id, actor, invitationId);
    }, true);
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

  /** OWN-003: an administrator asks to become an owner because the owner is gone; the others see it and can object. */
  @Get('v1/organizations/:organizationId/owner-request')
  ownerRequest(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => ownerRequests.status(id, this.id(orgId), actor), true);
  }

  @Post('v1/organizations/:organizationId/owner-request')
  @HttpCode(200)
  askForOwnership(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => ownerRequests.ask(id, this.id(orgId), body, actor), true);
  }

  @Post('v1/organizations/:organizationId/owner-request/actions')
  @HttpCode(200)
  ownerRequestAction(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => ownerRequests.act(id, this.id(orgId), body, actor), true);
  }

  /** OWN-004: an administrator announces that they leave, or takes it back. */
  @Post('v1/organizations/:organizationId/leaving')
  @HttpCode(200)
  announceLeaving(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationLeaving.announce(id, this.id(orgId), body, actor), true);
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
}
