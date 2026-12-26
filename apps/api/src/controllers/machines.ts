import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { PrivateBudgetClass } from '../request-budget.js';
import { budgetRejection, failedCredential, sendRejection } from '../request-budget-gate.js';
import { randomUUID } from 'node:crypto';
import { OperatorError } from '../operators.js';
import { readAgentChange, requestAgentChange } from '../agent-changes.js';
import { isMachinePass, issueMachinePass, machinePassEntry } from '../machine-passes.js';
import { machineClientId, machineEntry, type VerifiedMachine } from '../machine-sign-in.js';
import { standing } from '../standing.js';
import {
  requestBudgets, pool, platformApplications, machineIdentities, machineApps,
  verificationResults, verifyMachine
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Services and AI agents: their registrations, passes and the routes they call themselves. */
@Controller()
export class MachinesController extends RequestHandling {
  // MID-001: services and AI agents, for the person or organization that owns them.
  @Get('v1/machine-identities')
  machineIdentityList(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_machine_identity_query');
      return machineIdentities.identities(id, actor);
    }, true);
  }

  @Post('v1/machine-identities')
  machineIdentityCreate(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.create(id, actor, body), true, undefined, 'app-registration-write');
  }

  @Get('v1/machine-identities/:identityId')
  machineIdentityDetail(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.detail(id, actor, identityId), true);
  }

  @Post('v1/machine-identities/:identityId/stop')
  @HttpCode(200)
  machineIdentityStop(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.stop(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/responsible-person')
  @HttpCode(200)
  machineIdentityResponsible(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.takeResponsibility(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/key')
  @HttpCode(200)
  machineIdentityKey(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineIdentities.setKey(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/app-requests')
  @HttpCode(200)
  machineAppRequest(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineApps.request(id, actor, identityId, body), true);
  }

  @Post('v1/machine-identities/:identityId/app-requests/:permissionId/end')
  @HttpCode(200)
  machineAppWithdraw(@Req() req: any, @Res() res: any, @Param('identityId') identityId: string, @Param('permissionId') permissionId: string, @Body() body: any) {
    return this.withPerson(req, res, (id, _requestId, actor) => machineApps.withdraw(id, actor, identityId, permissionId, body), true);
  }

  /** MID-003: a signed-in service or agent gets a pass for one app. Never a person route. */
  @Post('v1/machine-passes')
  @HttpCode(200)
  machinePass(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => issueMachinePass(pool, machine, body));
  }

  /** MID-005: an AI agent asks the person before one change, and looks for the answer. Never a person route. */
  @Post('v1/machine-changes')
  @HttpCode(200)
  machineChangeRequest(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => requestAgentChange(pool, machine, body));
  }

  @Get('v1/machine-changes/:changeId')
  machineChangeRead(@Req() req: any, @Res() res: any, @Param('changeId') changeId: string) {
    return this.withMachine(req, res, machine => readAgentChange(pool, machine, changeId));
  }

  /** MID-002: an app asks what the service or agent holding this token or pass may do in it. Never a person route. */
  @Get('v1/machine-entry')
  machineEntry(@Req() req: any, @Res() res: any) {
    const clientId = () => {
      if (Object.keys(req.query).join() !== 'clientId') throw new OperatorError(400, 'invalid_machine_entry_query');
      return req.query.clientId;
    };
    return this.withMachine(req, res, machine => machineEntry(pool, machine, clientId()), pass => machinePassEntry(pool, pass, clientId()));
  }

  /** VER-001: ZeroTrust Verify sends the outcome of a check. Not found while no service is named in VERIFICATION_SERVICE_ID. */
  @Post('v1/verification-results')
  @HttpCode(200)
  verificationResult(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => verificationResults.record(machine, body), undefined, 'app-registration-write');
  }

  /** STD-001: an app's own service asks whether people and memberships it knows still stand. Never a person route. */
  @Post('v1/standing')
  @HttpCode(200)
  standing(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => standing(pool, machine, body));
  }

  /** PLT-001: a platform's own service asks for the sign-in of one new app, and follows it. Never a person route. */
  @Post('v1/platform-applications')
  @HttpCode(200)
  platformApplicationRequest(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withMachine(req, res, machine => platformApplications.request(machine, body), undefined, 'app-registration-write');
  }

  @Get('v1/platform-applications/:clientId')
  platformApplication(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withMachine(req, res, machine => platformApplications.read(machine, clientId));
  }

  @Post('v1/platform-applications/:clientId/check-address')
  @HttpCode(200)
  platformApplicationAddress(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withMachine(req, res, machine => platformApplications.checkAddress(machine, clientId), undefined, 'app-registration-write');
  }

  /** The caller is a machine's own token, or a pass where the route takes one. A person's token is refused. */
  private async withMachine(req: any, res: any, work: (machine: VerifiedMachine) => Promise<unknown>, passWork?: (pass: string) => Promise<unknown>,
    budgetClass: PrivateBudgetClass = 'private-read') {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return sendRejection(res, { status: 401, error: 'unauthorized' }, requestId);
    const refused = (status: 401 | 403, error: string) => sendRejection(res, failedCredential(requestBudgets, 'auth-resolution', req.socket?.remoteAddress, status, error), requestId);
    try {
      if (passWork && isMachinePass(token)) {
        try { return res.json(await passWork(token)); }
        catch (error) {
          // An unknown pass names nobody, so it is charged to the caller's address.
          if (error instanceof OperatorError && error.status === 403) return refused(403, error.code);
          throw error;
        }
      }
      const machine = await verifyMachine(token).catch(() => null);
      if (!machine) return refused(401, 'unauthorized');
      const budget = requestBudgets.decidePrivate(budgetClass, { personId: machine.identityId, clientId: machineClientId(machine.identityId) });
      if (!budget.allowed) return sendRejection(res, budgetRejection(budget), requestId);
      return res.json(await work(machine));
    } catch (error) {
      if (error instanceof OperatorError) return res.status(error.status).json({ error: error.code, requestId });
      console.error(JSON.stringify({ event: 'machine_request.unavailable', requestId }));
      return res.status(503).json({ error: 'identity_unavailable', requestId });
    }
  }
}
