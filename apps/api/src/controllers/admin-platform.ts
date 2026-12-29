import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { OperatorError } from '../operators.js';
import { auditCsvFilename, AuditToolsStore } from '../audit-tools.js';
import { parseAdminDirectoryQuery } from '../admin-directory-query.js';
import {
  operators, adminStaffImport, organizationDirectory, organizationInspection, organizationSuspension, auditTools,
  platformRegistration, legalLinks, pageSpeed, billing, termsVersions,
  platformAi
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Operator console: organizations, audit, registration switch, legal links, terms, AI and billing. */
@Controller()
export class AdminPlatformController extends RequestHandling {
  @Get('v1/admin/registration')
  operatorRegistration(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRegistration.detail(id, actor));
  }

  @Post('v1/admin/registration')
  @HttpCode(200)
  operatorRegistrationChange(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformRegistration.change(id, body, actor));
  }

  @Get('v1/admin/page-speed')
  operatorPageSpeed(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => pageSpeed.overview(id, actor));
  }

  @Get('v1/admin/billing')
  operatorBilling(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.overview(id, actor));
  }

  @Post('v1/admin/billing/plans')
  @HttpCode(200)
  operatorAddPlan(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.addPlan(id, body, actor));
  }

  @Post('v1/admin/billing/plans/:planId/retire')
  @HttpCode(200)
  operatorRetirePlan(@Req() req: any, @Res() res: any, @Param('planId') planId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.retirePlan(id, planId, body, actor));
  }

  @Put('v1/admin/billing/organizations/:organizationId/plan')
  operatorSetPlan(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.setPlan(id, orgId, body, actor));
  }

  @Post('v1/admin/billing/invoices')
  @HttpCode(200)
  operatorIssueInvoice(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.issue(id, body, actor));
  }

  @Post('v1/admin/billing/invoices/:invoiceId/settle')
  @HttpCode(200)
  operatorSettleInvoice(@Req() req: any, @Res() res: any, @Param('invoiceId') invoiceId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => billing.settle(id, invoiceId, body, actor));
  }

  @Get('v1/admin/ai')
  operatorAi(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.detail(id, req.query, actor));
  }

  @Post('v1/admin/ai')
  @HttpCode(200)
  operatorAiChange(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.changeSetting(id, body, actor));
  }

  @Post('v1/admin/ai/descriptions/:applicationId/retry')
  @HttpCode(200)
  operatorAiDescriptionRetry(@Req() req: any, @Res() res: any, @Param('applicationId') appId: string, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => platformAi.retry(id, appId, body, actor));
  }

  @Get('v1/admin/organizations')
  operatorOrganizations(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, async (id, _requestId, actor) => {
      await operators.require(id, 'read');
      const query = parseAdminDirectoryQuery(req.query, 'organizations');
      return operators.organizations(id, query.q, query.after, query.status, actor);
    });
  }

  /** SCIM-001: the staff import switch for one organization. */
  @Get('v1/admin/organizations/:organizationId/staff-import')
  operatorStaffImport(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminStaffImport.detail(id, orgId, actor));
  }

  @Post('v1/admin/organizations/:organizationId/staff-import')
  @HttpCode(200)
  operatorStaffImportChange(@Req() req: any, @Res() res: any, @Param('organizationId') orgId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => adminStaffImport.change(id, orgId, body, actor));
  }

  @Get('v1/admin/organizations/:organizationId')
  operatorOrganizationDetail(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationInspection.detail(id, organizationId, actor));
  }

  /** ORG-003. Suspends an organization that breaks the rules, or lifts the suspension. */
  @Get('v1/admin/organizations/:organizationId/suspension')
  adminOrganizationSuspension(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationSuspension.detail(id, organizationId, actor));
  }

  @Post('v1/admin/organizations/:organizationId/suspension')
  @HttpCode(200)
  adminOrganizationSuspensionChange(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationSuspension.change(id, organizationId, body, actor));
  }

  /** DIR-004. Takes an organization's public listing down, or lets its owner choose again. */
  @Post('v1/admin/organizations/:organizationId/directory')
  @HttpCode(200)
  adminOrganizationDirectory(@Req() req: any, @Res() res: any, @Param('organizationId') organizationId: string, @Body() body: unknown) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => organizationDirectory.moderate(id, organizationId, body, actor));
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

  @Get('v1/admin/terms-versions')
  operatorTermsVersions(@Req() req: any, @Res() res: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => {
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_admin_query');
      return termsVersions.list(id, actor);
    });
  }

  @Post('v1/admin/terms-versions')
  @HttpCode(200)
  operatorPublishTermsVersion(@Req() req: any, @Res() res: any, @Body() body: any) {
    return this.withOperatorPerson(req, res, (id, _requestId, actor) => termsVersions.publish(id, body, actor));
  }
}
