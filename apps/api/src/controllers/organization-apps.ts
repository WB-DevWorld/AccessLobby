import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import {
  organizationInstallations, organizationAssignments, accessRequests, accessReviews, ruleRenewals,
  jobRules, delegations
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** The apps of an organization: who has access, requests, reviews and rules. */
@Controller()
export class OrganizationAppsController extends RequestHandling {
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
}
