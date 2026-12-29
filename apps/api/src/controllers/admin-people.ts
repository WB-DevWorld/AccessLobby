import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { operatorAssuranceCapability } from '../operator-assurance.js';
import { parseAdminDirectoryQuery } from '../admin-directory-query.js';
import {
  settings, operators, personControls, personEmailLookup, adminDeletionRequests,
  invitationReports, sessionInspection, adminRecoveryRequests, adminOwnerRequests, personRelationships, operatorDirectory,
  platformRoles, operatorApprovals, operatorWaiting
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Operator console: access, people, their sessions and roles, approvals and requests about accounts. */
@Controller()
export class AdminPeopleController extends RequestHandling {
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

  /** OWN-003: companies whose owner is gone. */
  @Get('v1/admin/owner-requests')
  operatorOwnerRequests(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminOwnerRequests.list(id, req.query, actor));
  }

  @Post('v1/admin/owner-requests/:requestId/decision')
  @HttpCode(200)
  operatorOwnerDecision(@Req() req: any, @Res() res: any, @Param('requestId') requestId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminOwnerRequests.decide(id, requestId, body, actor));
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
}
