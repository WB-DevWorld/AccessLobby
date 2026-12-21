import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { OperatorError } from '../operators.js';
import { accountExportFilename } from '../account-export.js';
import { accountSessionQuery } from '../account-session-query.js';
import {
  accountSessions, accountConnections, accountExport, accountDeletion, accountDevices,
  accountApplicationAccess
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
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_account_connections_query');
      return accountConnections.connections(id, actor);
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

  @Post('v1/account/connections/:clientId/disconnect')
  @HttpCode(200)
  disconnectAccountConnection(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string, @Body() body: unknown) {
    return this.withPerson(req, res, (id, _requestId, actor) => accountConnections.disconnect(id, actor, clientId, body), true);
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

  @Get('v1/account/application-access')
  accountApplicationAccessList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).some(key => key !== 'after')) throw new OperatorError(400, 'invalid_account_application_access_query');
      return accountApplicationAccess.list(id, actor, req.query.after);
    }, true);
  }
}
