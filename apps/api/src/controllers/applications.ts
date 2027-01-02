import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { AuthenticatedSubject } from '../auth.js';
import { ApplicationError } from '../applications.js';
import { OperatorError } from '../operators.js';
import { applicationGrantsCsvFilename, ApplicationGrantsStore } from '../application-grants.js';
import {
  applications, testApplications, applicationLifecycle, organizationDirectory, pageView,
  applicationTransfers, applicationMoves, organizationInstallations, applicationGrants, ownedApplicationPage, ownerApplicationProgress,
  applicationSignup, applicationInsights, applicationKeys, applicationChanges, noticeEndpoints,
  applicationSupport, entryRequests, applicationRequests, applicationGroups, applicationConnection, machineApps, sharingPermissions,
  applicationDirectory, applicationPictures, marketInsights
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Applications a person owns or may enter, their groups, tests, transfers and sharing. */
@Controller()
export class ApplicationsController extends RequestHandling {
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

  /** NOTE-002: every request that waits for this person's answer, and whether they want an email about new ones. */
  @Get('v1/application-requests')
  waitingApplicationRequests(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationRequests.list(id, actor), true);
  }

  @Post('v1/application-requests/email')
  @HttpCode(200)
  setApplicationRequestEmail(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationRequests.setEmail(id, body, actor), true);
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

  @Post('v1/applications/:applicationId/sharing-requests')
  proposeSharingRequest(@Req() req: any, @Res() res: any, @Param('applicationId') applicationId: string, @Body() body: any) {
    return this.withSharing(req, res, (id, actor) => sharingPermissions.propose(id, actor, applicationId, body));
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

  @Post('v1/application-transfers/:transferId/decision')
  @HttpCode(200)
  decideApplicationTransfer(@Req() req: any, @Res() res: any, @Param('transferId') transferId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationTransfers.decide(id, transferId, body, actor), true);
  }

  // OWN-005: an organization's app moves to another organization or to a person.
  @Get('v1/applications/:applicationId/move')
  applicationMove(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationMoves.forApplication(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/move')
  @HttpCode(200)
  startApplicationMove(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationMoves.start(id, appId, body, actor), true);
  }

  @Post('v1/application-moves/:moveId/decision')
  @HttpCode(200)
  decideApplicationMove(@Req() req: any, @Res() res: any, @Param('moveId') moveId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applicationMoves.decide(id, moveId, body, actor), true);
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

  // ENT-001: a person who was not let in asks, and the app's managers see it. Saying yes is the grant below.
  @Get('v1/entry-requests')
  myWaitingEntryRequests(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.waiting(id, actor), true);
  }

  @Post('v1/entry-requests/:clientId/withdraw')
  @HttpCode(200)
  withdrawEntryRequest(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.withdraw(id, clientId, actor), true);
  }

  @Get('v1/entry-requests/:clientId')
  myEntryRequest(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.mine(id, clientId, actor), true);
  }

  @Post('v1/entry-requests/:clientId')
  @HttpCode(200)
  askForEntry(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.ask(id, clientId, body, actor), true);
  }

  @Get('v1/applications/:applicationId/entry-requests')
  applicationEntryRequests(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.list(id, appId, actor), true);
  }

  @Post('v1/applications/:applicationId/entry-requests/:personId/decline')
  @HttpCode(200)
  declineEntryRequest(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => entryRequests.decline(id, appId, personId, actor), true);
  }

  @Post('v1/applications/:applicationId/grants')
  grantApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.grant(id, appId, body?.personId, body?.expiresAt, actor), true);
  }

  @Get('v1/applications/:applicationId/grants')
  applicationGrantList(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after' && key !== 'q')) throw new ApplicationError(400, 'invalid_grant_query');
      return applicationGrants.list(id, appId, req.query.after, actor, req.query.q);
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

  @Delete('v1/applications/:applicationId/grants/:personId')
  revokeApplication(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Param('personId') personId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => applications.revoke(id, appId, personId, actor), true);
  }
}
