import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { AuthenticatedSubject } from '../auth.js';
import { OperatorError } from '../operators.js';
import { parseAdminDirectoryQuery } from '../admin-directory-query.js';
import { outsideAppsEnabled } from '../sharing-permissions.js';
import {
  operators, applicationReviews, activationJobs, applicationSuspension, applicationLaunch,
  applicationLogo, applicationReadiness, applicationSignup, applicationChanges, sharingPermissions,
  companyChecks, adminMachineIdentities, applicationPictures, platformDirectory
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Operator console: application review, launch, sign-up, suspension, activation, services and the directory. */
@Controller()
export class AdminApplicationsController extends RequestHandling {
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

  // CNS-002: the company behind an outside app is checked, and so is what each of its apps asks for.
  private withCompanyReview(req: any, res: any, work: (actor: string, auth: AuthenticatedSubject) => Promise<unknown>) {
    return this.withOperatorPerson(req, res, (actor, _requestId, auth) => {
      if (!outsideAppsEnabled()) throw new OperatorError(404, 'not_found');
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_company_query');
      return work(actor, auth);
    });
  }
}
