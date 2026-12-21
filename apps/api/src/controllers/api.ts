import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { AuthenticatedSubject } from '../auth.js';
import { OrganizationError, validId } from '../organizations.js';
import { membershipsContract, membershipsContractHeader, parseOrganizationCreateBody, parseOrganizationProfileBody } from '../organization-profile.js';
import { ApplicationError } from '../applications.js';
import { OperatorError } from '../operators.js';
import { operatorAssuranceCapability } from '../operator-assurance.js';
import { auditCsvFilename, AuditToolsStore } from '../audit-tools.js';
import { applicationGrantsCsvFilename, ApplicationGrantsStore } from '../application-grants.js';
import { parseAdminDirectoryQuery } from '../admin-directory-query.js';
import {
  settings, applications, organizations, organizationWorkspace, operators,
  applicationReviews, personControls, adminDeletionRequests, applicationLifecycle, activationJobs,
  applicationSuspension, sessionInspection, organizationInspection, applicationLaunch, applicationLogo,
  auditTools, applicationGrants, applicationReadiness, personRelationships, operatorDirectory,
  invitationLinks, ownedApplicationPage, ownerApplicationProgress, platformRoles, platformRegistration,
  applicationSignup, legalLinks
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Operator console, application and organization routes. */
@Controller()
export class ApiController extends RequestHandling {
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

  @Get('v1/admin/deletion-requests')
  operatorDeletionRequests(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminDeletionRequests.list(id, req.query, actor));
  }

  @Post('v1/admin/deletion-requests/:requestId/decision')
  @HttpCode(200)
  operatorDeletionDecision(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminDeletionRequests.decide(id, requestId, body, actor));
  }

  @Post('v1/admin/people/:personId/status')
  @HttpCode(200)
  operatorPersonStatus(@Req() req: any, @Res() res: any, @Param('personId') personId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => personControls.change(id, personId, body, actor));
  }

  // ADR 031: governance actions always need native step-up (acr 2), even where
  // OPERATOR_MFA_REQUIRED is still false; the stores enforce it per request.
  @Post('v1/admin/people/:personId/roles')
  @HttpCode(200)
  operatorPersonRoles(@Req() req: any, @Res() res: any, @Param('personId') personId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRoles.change(id, personId, body, actor));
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

  @Get('v1/admin/organizations/:organizationId')
  operatorOrganizationDetail(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.detail(id, organizationId, actor));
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
      return contract === 'accesslobby.memberships.v0.1'
        ? { contract, person: { id }, organizations: await organizations.activeMemberships(id, actor), requestId }
        : { contract, person: { id }, organizations: await organizations.activeMemberships(id, actor, true), requestId };
    });
  }

  @Post('v1/applications')
  requestApplication(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.request(id, body, actor), true, undefined, 'app-registration-write');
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

  @Post('v1/applications/:applicationId/verify-origin')
  verifyApplicationOrigin(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.verifyOrigin(id, appId, actor), true);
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

  @Get('v1/application-entry')
  applicationEntry(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, async (id, requestId, actor) => ({
      contract: 'accesslobby.app-entry.v0.1', ...await applications.entry(id, actor.client, actor), requestId,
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
      return organizations.create(id, input.name, actor, input.profile);
    }, true);
  }

  @Patch('v1/organizations/:organizationId/profile')
  updateOrganizationProfile(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) =>
      organizations.updateProfile(id, this.id(orgId), parseOrganizationProfileBody(body), actor), true);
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

  @Get('v1/organizations/:organizationId/invitations')
  organizationInvitations(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizationWorkspace.invitations(id, this.id(orgId), req.query, actor), true);
  }

  @Post('v1/organizations/:organizationId/invitations')
  invite(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.invite(id, this.id(orgId), body?.personId, body?.role, actor), true);
  }

  @Post('v1/invitations/:invitationId/respond')
  respond(@Req() req: any, @Res() res: any, @Param('invitationId') invitationId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => invitationLinks.respond(id, actor, invitationId, body), true);
  }

  @Delete('v1/organizations/:organizationId/invitations/:invitationId')
  revokeInvitation(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('invitationId') invitationId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.revoke(id, this.id(orgId), this.id(invitationId), actor), true);
  }

  @Patch('v1/organizations/:organizationId/members/:personId')
  updateMember(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('personId') personId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.changeRole(id, this.id(orgId), this.id(personId), body?.role, actor), true);
  }

  @Delete('v1/organizations/:organizationId/members/:personId')
  removeMember(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => organizations.leaveOrRemove(id, this.id(orgId), this.id(personId), actor), true);
  }

  private id(value: string) {
    if (!validId(value)) throw new OrganizationError(400, 'invalid_id');
    return value;
  }
}
