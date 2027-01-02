import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { OperatorError } from '../operators.js';
import { accountExportFilename } from '../account-export.js';
import { accountSessionQuery } from '../account-session-query.js';
import {
  accountSessions, accountConnections, accountResponsibilities, accountExport, accountDeletion,
  accountRecovery, accountMerges, accountDevices, organizationChoices, accountApplicationAccess, sharingRecord,
  verificationResults, termsAcceptance, personAgents, applicationMoves
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** The signed-in person's own account. */
@Controller()
export class AccountController extends RequestHandling {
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

  /** OWN-005: apps that an organization offers to move to the signed-in person. */
  @Get('v1/account/application-moves')
  accountApplicationMoves(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_application_moves_query');
      return applicationMoves.forPerson(id, actor);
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

  /** MRG-001: joining two accounts of the same person. */
  @Get('v1/account/merge')
  accountMergeStatus(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_account_merge_query');
      return accountMerges.status(id, actor);
    }, true);
  }

  @Post('v1/account/merge/start')
  @HttpCode(200)
  accountMergeStart(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountMerges.start(id, actor, body), true);
  }

  @Post('v1/account/merge/join')
  @HttpCode(200)
  accountMergeJoin(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountMerges.join(id, actor, body), true);
  }

  @Post('v1/account/merge/confirm')
  @HttpCode(200)
  accountMergeConfirm(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountMerges.confirm(id, actor, body), true);
  }

  @Post('v1/account/merge/stop')
  @HttpCode(200)
  accountMergeStop(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountMerges.stop(id, actor, body), true);
  }

  @Post('v1/account/merge/undo')
  @HttpCode(200)
  accountMergeUndo(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountMerges.undo(id, actor, body), true);
  }

  /** For the account that a merge closed: every other route refuses it. */
  @Get('v1/account/merge/closed')
  accountMergeClosedStatus(@Req() req: any, @Res() res: any) {
    return this.withClosedAccount(req, res, (id, actor) => accountMerges.closedStatus(id, actor));
  }

  @Post('v1/account/merge/closed/undo')
  @HttpCode(200)
  accountMergeClosedUndo(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withClosedAccount(req, res, (id, actor) => accountMerges.undoClosed(id, actor, body));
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

  @Get('v1/account/verification')
  accountVerification(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => verificationResults.own(id, actor), true);
  }

  @Get('v1/account/application-access')
  accountApplicationAccessList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after')) throw new OperatorError(400, 'invalid_account_application_access_query');
      return accountApplicationAccess.list(id, actor, req.query.after);
    }, true);
  }
}
