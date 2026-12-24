import { Router } from './core/router.js';
import * as AuthC from './controllers/auth.js';
import * as Analytics from './controllers/analytics.js';
import * as AuditC from './controllers/audit.js';
import * as Availability from './controllers/availability.js';
import * as Dup from './controllers/duplicates.js';
import * as Hr from './controllers/hr.js';
import * as Integrations from './controllers/integrations.js';
import * as Payroll from './controllers/payroll.js';
import * as HrR from './crud/hr.js';
import * as Notifications from './controllers/notifications.js';
import * as Campaigns from './controllers/campaigns.js';
import * as Partners from './controllers/partners.js';
import * as Pipeline from './controllers/pipeline.js';
import * as Quotations from './controllers/quotations.js';
import * as Roles from './controllers/roles.js';
import * as SettingsC from './controllers/settings.js';
import * as Users from './controllers/users.js';
import * as VisitPhotos from './controllers/visitPhotos.js';
import { mount } from './crud/engine.js';
import * as CR from './crud/campaigns.js';
import * as P from './crud/partners.js';
import * as R from './crud/resources.js';

/**
 * The CRM API. Every admin route names the permission it requires (null = any signed-in user); the router checks the
 * session, the CSRF token on writes and the permission before the handler runs. Resource modules (leads, customers,
 * properties, …) get list / search / filter / export / show / create / update / delete from the CRUD engine.
 */
export function buildRouter(): Router {
  const r = new Router();

  r.public('GET', '/health', AuthC.health);

  // webhooks called by Meta (Facebook / Instagram Lead Ads, WhatsApp) and by property portals — authenticated by
  // Meta's signature and by the secret token in each portal's URL, not by a session
  r.public('GET', '/hooks/meta', Integrations.metaVerify);
  r.public('POST', '/hooks/meta', Integrations.metaReceive);
  r.public('GET', '/hooks/portals/{channel}/{token}', Integrations.portalReceive);
  r.public('POST', '/hooks/portals/{channel}/{token}', Integrations.portalReceive);
  r.public('GET', '/hooks/web/{channel}/{token}', Integrations.portalReceive);
  r.public('POST', '/hooks/web/{channel}/{token}', Integrations.portalReceive);
  r.public('GET', '/hooks/google-ads/{token}', Integrations.googleReceive);
  r.public('POST', '/hooks/google-ads/{token}', Integrations.googleReceive);
  r.public('GET', '/feeds/opv/{token}/listings', Integrations.opvFeed);
  r.public('GET', '/feeds/{channel}/{token}/listings', Integrations.opvFeed);
  // campaigns: tracking, unsubscribe and provider callbacks
  r.public('GET', '/t/o/{token}', Campaigns.trackOpen);
  r.public('GET', '/t/c/{token}', Campaigns.trackClick);
  r.public('GET', '/t/u/{token}', Campaigns.unsubscribe);
  r.public('POST', '/t/u/{token}', Campaigns.unsubscribe);
  r.public('GET', '/hooks/msg91/{token}', Campaigns.msg91Hook);
  r.public('POST', '/hooks/msg91/{token}', Campaigns.msg91Hook);
  r.public('POST', '/hooks/bland/{token}', Campaigns.blandHook);

  // authentication & own account
  r.public('POST', '/admin/auth/login', AuthC.login);
  r.public('POST', '/admin/auth/logout', AuthC.logout);
  r.public('GET', '/admin/auth/me', AuthC.me);
  r.admin('POST', '/admin/auth/password', AuthC.changePassword, null);
  r.admin('GET', '/admin/auth/sessions', AuthC.sessions, null);
  r.admin('POST', '/admin/auth/logout-others', AuthC.logoutOthers, null);

  // shared lookups, dashboard, notifications
  r.admin('GET', '/admin/options', Users.options, null);
  r.admin('GET', '/admin/dashboard', Analytics.dashboard, 'dashboard.view');
  r.admin('GET', '/admin/notifications', Notifications.index, null);
  r.admin('POST', '/admin/notifications/read', Notifications.markRead, null);
  r.admin('POST', '/admin/notifications/unread', Notifications.markUnread, null);
  r.admin('DELETE', '/admin/notifications', Notifications.clearRead, null);
  r.admin('DELETE', '/admin/notifications/{id}', Notifications.destroy, null);

  // lead management & pipeline (the fixed paths are registered before the {id} routes)
  r.admin('GET', '/admin/pipeline', Pipeline.board, 'leads.view');
  r.admin('POST', '/admin/leads/assign', Pipeline.bulkAssign, 'leads.assign');
  r.admin('GET', '/admin/leads/duplicates', Dup.index, 'leads.merge');
  r.admin('GET', '/admin/leads/duplicate-check', Dup.check, 'leads.view');
  r.admin('POST', '/admin/leads/merge', Dup.merge, 'leads.merge');
  r.admin('POST', '/admin/leads/duplicates/dismiss', Dup.dismiss, 'leads.merge');
  r.admin('POST', '/admin/leads/{id}/stage', Pipeline.moveStage, 'leads.edit');
  r.admin('POST', '/admin/leads/{id}/activities', Pipeline.addActivity, 'leads.edit');
  r.admin('POST', '/admin/leads/{id}/convert', Pipeline.convert, 'customers.create');
  mount(r, R.leads);
  mount(r, R.stages);
  mount(r, R.leadSources);

  // customers, inventory, visits, tasks
  mount(r, R.customers);
  mount(r, R.projects);
  mount(r, R.properties);
  // availability (fixed paths before {id})
  r.admin('GET', '/admin/availability', Availability.index, 'properties.view');
  r.admin('GET', '/admin/availability/version', Availability.version, 'properties.view');
  r.admin('POST', '/admin/availability/bulk', Availability.bulk, 'availability.manage');
  r.admin('GET', '/admin/availability/{id}', Availability.show, 'properties.view');
  r.admin('POST', '/admin/availability/{id}/status', Availability.changeStatus, 'availability.manage');
  r.admin('POST', '/admin/availability/{id}/reserve', Availability.reserve, 'availability.manage');
  r.admin('POST', '/admin/availability/{id}/assign', Availability.assign, 'availability.manage');
  mount(r, R.visits);
  // site visit images (access is decided per upload: own vs all — see controllers/visitPhotos.ts)
  r.admin('GET', '/admin/visit-albums', VisitPhotos.index, null);
  r.admin('POST', '/admin/visit-albums', VisitPhotos.create, null);
  r.admin('GET', '/admin/visit-albums/{id}', VisitPhotos.show, null);
  r.admin('PATCH', '/admin/visit-albums/{id}', VisitPhotos.update, null);
  r.admin('DELETE', '/admin/visit-albums/{id}', VisitPhotos.destroy, null);
  r.admin('POST', '/admin/visit-albums/{id}/photos', VisitPhotos.upload, null);
  r.admin('DELETE', '/admin/visit-photos/{id}', VisitPhotos.destroyPhoto, null);
  r.admin('GET', '/admin/visit-photos/{id}/{variant}', VisitPhotos.file, null);
  mount(r, R.tasks);

  // pricing & quotations
  mount(r, R.pricingItems);
  r.admin('POST', '/admin/quotations', Quotations.create, 'quotations.create');
  r.admin('PATCH', '/admin/quotations/{id}', Quotations.updateQuote, 'quotations.edit');
  mount(r, R.quotations, ['create', 'update']);

  // sales & bookings, accounts
  mount(r, R.bookings);

  r.admin('GET', '/admin/partners/tree', Partners.tree, 'partners.view');
  r.admin('GET', '/admin/partners/summary', Partners.summary, 'partners.view');
  r.admin('POST', '/admin/partners/{id}/verify', Partners.verify, 'partners.approve');
  r.admin('POST', '/admin/partners/{id}/status', Partners.setStatus, 'partners.approve');
  mount(r, P.partners);
  r.admin('GET', '/admin/partner-commissions/payable', Partners.payable, 'commissions.pay');
  r.admin('POST', '/admin/partner-commissions/approve', Partners.approveCommissions, 'commissions.approve');
  r.admin('POST', '/admin/partner-commissions/{id}/cancel', Partners.cancelCommission, 'commissions.approve');
  mount(r, P.commissions, ['create', 'update', 'remove']);
  r.admin('POST', '/admin/partner-payouts', Partners.createPayout, 'commissions.pay');
  mount(r, P.payouts, ['create']);

  // campaigns & automations
  r.admin('GET', '/admin/campaign-setup', Campaigns.setup, 'campaigns.view');
  r.admin('PUT', '/admin/campaign-setup/{provider}', Campaigns.saveSetup, 'campaigns.manage');
  r.admin('GET', '/admin/campaign-setup/whatsapp-templates', Campaigns.whatsappTemplates, 'campaigns.manage');
  r.admin('POST', '/admin/campaign-audiences/preview', Campaigns.previewAudience, 'campaigns.view');
  r.admin('GET', '/admin/campaigns/analytics', Campaigns.analytics, 'campaigns.view');
  r.admin('POST', '/admin/campaigns/test', Campaigns.test, 'campaigns.manage');
  r.admin('POST', '/admin/campaigns/process', Campaigns.processNow, 'campaigns.send');
  r.admin('POST', '/admin/campaigns/{id}/send', Campaigns.send, 'campaigns.send');
  r.admin('POST', '/admin/campaigns/{id}/schedule', Campaigns.schedule, 'campaigns.send');
  r.admin('POST', '/admin/campaigns/{id}/{action}', Campaigns.setState, 'campaigns.send');
  mount(r, CR.templates);
  mount(r, CR.audiences);
  mount(r, CR.campaigns);
  mount(r, CR.recipients, ['create', 'update', 'remove']);
  mount(r, CR.optouts, ['update']);
  mount(r, CR.automations);
  mount(r, R.payments);
  r.admin('GET', '/admin/accounts/summary', Analytics.accountsSummary, 'accounts.view');
  mount(r, R.ledger);

  // reports & team
  r.admin('GET', '/admin/reports/{type}/export', Analytics.exportReport, 'reports.export');
  r.admin('GET', '/admin/reports/{type}', Analytics.report, 'reports.view');
  r.admin('GET', '/admin/team-performance', Analytics.teamPerformance, 'teams.view');
  mount(r, R.teams);
  mount(r, R.targets);

  // users, roles & permissions, audit, settings
  r.admin('GET', '/admin/users', Users.index, 'users.view');
  r.admin('POST', '/admin/users', Users.create, 'users.manage');
  r.admin('PATCH', '/admin/users/{id}', Users.updateUser, 'users.manage');
  r.admin('DELETE', '/admin/users/{id}', Users.destroy, 'users.manage');
  r.admin('GET', '/admin/roles', Roles.index, 'roles.manage');
  r.admin('POST', '/admin/roles', Roles.create, 'roles.manage');
  r.admin('PATCH', '/admin/roles/{id}', Roles.updateRole, 'roles.manage');
  r.admin('DELETE', '/admin/roles/{id}', Roles.destroy, 'roles.manage');
  r.admin('GET', '/admin/audit-logs', AuditC.index, 'audit.view');
  // ---------------------------------------------------------------- employees, attendance, leave, payroll
  // My workspace (any signed-in user linked to an employee profile)
  r.admin('GET', '/admin/me', Hr.myOverview, null);
  r.admin('POST', '/admin/me/check-in', Hr.checkIn, null);
  r.admin('POST', '/admin/me/check-out', Hr.checkOut, null);
  r.admin('GET', '/admin/me/attendance', Hr.myAttendance, null);
  r.admin('POST', '/admin/me/corrections', Hr.requestCorrection, null);
  r.admin('POST', '/admin/me/corrections/{id}/cancel', Hr.cancelCorrection, null);
  r.admin('GET', '/admin/me/leave', Hr.myLeave, null);
  r.admin('POST', '/admin/me/leave', Hr.applyMyLeave, null);
  r.admin('POST', '/admin/me/leave/{id}/cancel', Hr.cancelMyLeave, null);
  r.admin('GET', '/admin/me/payslips', Payroll.myPayslips, null);
  // Employees
  r.admin('GET', '/admin/employees/{id}/salary-history', Payroll.salaryHistory, 'payroll.view');
  mount(r, HrR.employees);
  mount(r, HrR.departments);
  mount(r, HrR.salaryStructures);
  // Attendance (fixed paths before {id})
  r.admin('GET', '/admin/attendance/today', Hr.today, 'attendance.view_all');
  r.admin('GET', '/admin/attendance/register', Hr.register, 'attendance.view_all');
  r.admin('GET', '/admin/attendance/register/export', Hr.exportRegister, 'hr.reports');
  mount(r, HrR.attendance);
  mount(r, HrR.holidays);
  r.admin('GET', '/admin/attendance-corrections', Hr.corrections, 'attendance.view_all');
  r.admin('POST', '/admin/attendance-corrections/{id}/decide', Hr.decideCorrection, 'attendance.manage');
  // Leave (approvers are checked per request: leave.approve or the reporting manager)
  r.admin('GET', '/admin/leave-requests', Hr.leaveRequests, null);
  r.admin('POST', '/admin/leave-requests', Hr.applyLeaveFor, 'leave.approve');
  r.admin('POST', '/admin/leave-requests/{id}/decide', Hr.decideLeave, null);
  r.admin('POST', '/admin/leave-requests/{id}/cancel', Hr.cancelLeave, null);
  r.admin('GET', '/admin/leave-balances', Hr.leaveBalances, 'leave.view_all');
  mount(r, HrR.leaveTypesResource);
  // Payroll & payslips
  r.admin('GET', '/admin/payroll-runs', Payroll.runs, 'payroll.view');
  r.admin('POST', '/admin/payroll-runs', Payroll.generate, 'payroll.manage');
  r.admin('GET', '/admin/payroll-runs/{id}', Payroll.showRun, 'payroll.view');
  r.admin('DELETE', '/admin/payroll-runs/{id}', Payroll.destroyRun, 'payroll.manage');
  r.admin('POST', '/admin/payroll-runs/{id}/recalculate', Payroll.recalculate, 'payroll.manage');
  r.admin('POST', '/admin/payroll-runs/{id}/approve', Payroll.approve, 'payroll.approve');
  r.admin('POST', '/admin/payroll-runs/{id}/reopen', Payroll.reopen, 'payroll.approve');
  r.admin('POST', '/admin/payroll-runs/{id}/pay-all', Payroll.payAll, 'payroll.manage');
  r.admin('GET', '/admin/payroll-runs/{id}/payslips.zip', Payroll.payslipsZip, 'payroll.view');
  r.admin('GET', '/admin/payroll-runs/{id}/export', Payroll.exportRun, 'hr.reports');
  r.admin('PATCH', '/admin/payroll-items/{id}', Payroll.updateItem, 'payroll.manage');
  r.admin('POST', '/admin/payroll-items/{id}/pay', Payroll.payItem, 'payroll.manage');
  r.admin('POST', '/admin/payroll-items/{id}/unpay', Payroll.unpayItem, 'payroll.manage');
  r.admin('GET', '/admin/payroll-items/{id}/payslip.pdf', Payroll.payslip, null);
  r.admin('GET', '/admin/payslips', Payroll.payslips, 'payroll.view');
  r.admin('GET', '/admin/hr-settings', SettingsC.hrShow, 'hr.settings');
  r.admin('PUT', '/admin/hr-settings', SettingsC.hrSave, 'hr.settings');

  // lead integrations & the central inbox of every enquiry received
  r.admin('GET', '/admin/integrations', Integrations.index, 'integrations.manage');
  r.admin('POST', '/admin/integrations/parse-test', Integrations.parseTest, 'integrations.manage');
  r.admin('POST', '/admin/integrations/import', Integrations.importFile, 'integrations.manage');
  r.admin('PUT', '/admin/integrations/{channel}', Integrations.save, 'integrations.manage');
  r.admin('POST', '/admin/integrations/{channel}/verify', Integrations.verify, 'integrations.manage');
  r.admin('POST', '/admin/integrations/{channel}/subscribe', Integrations.subscribe, 'integrations.manage');
  r.admin('POST', '/admin/integrations/{channel}/sync', Integrations.sync, 'integrations.manage');
  r.admin('POST', '/admin/integrations/{channel}/rotate', Integrations.rotate, 'integrations.manage');
  r.admin('GET', '/admin/lead-inbox', Integrations.inbox, 'leads.view_all');
  r.admin('GET', '/admin/lead-inbox/{id}', Integrations.inboxShow, 'leads.view_all');
  r.admin('POST', '/admin/lead-inbox/{id}/retry', Integrations.inboxRetry, 'integrations.manage');

  r.admin('GET', '/admin/settings', SettingsC.show, 'settings.manage');
  r.admin('PUT', '/admin/settings', SettingsC.save, 'settings.manage');

  return r;
}
