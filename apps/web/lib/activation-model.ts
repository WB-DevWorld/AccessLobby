import { adminHash, adminUuid } from './admin-model';
import { activationQueueFiltersMatch, type ActivationQueueQuery } from './activation-queue';

export const activationContract = 'accesslobby.activation-jobs.v0.1';
export interface ActivationJob {
  id: string; applicationId: string; applicationName: string; clientId: string; applicationStatus: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed'; attempt: number; maxAttempts: number;
  configurationHash: string; reviewReference: string; requestedBy: string; createdAt: string; updatedAt: string;
  lastError: string | null; retryable: boolean; leaseExpiresAt: string | null;
}
const record = (value: unknown): value is Record<string, unknown> => typeof value==='object' && value!==null && !Array.isArray(value);
const text = (value: unknown, max=120): value is string => typeof value==='string' && value.length>0 && value.length<=max && !/[\x00-\x1f\x7f]/.test(value);
const date = (value: unknown): value is string => typeof value==='string' && value.length<=40 && Number.isFinite(Date.parse(value));
function job(value: unknown): ActivationJob | null {
  if(!record(value) || !adminUuid(value.id) || !adminUuid(value.applicationId) || !adminUuid(value.requestedBy) ||
    !text(value.applicationName) || !text(value.clientId,80) || !['requested','cancelled','active','suspended'].includes(String(value.applicationStatus)) ||
    !['queued','running','succeeded','failed'].includes(String(value.status)) || !Number.isSafeInteger(value.attempt) || Number(value.attempt)<0 ||
    !Number.isSafeInteger(value.maxAttempts) || Number(value.maxAttempts)<1 || Number(value.maxAttempts)>5 || Number(value.attempt)>Number(value.maxAttempts) ||
    !adminHash(value.configurationHash) || !text(value.reviewReference) || !date(value.createdAt) || !date(value.updatedAt) ||
    typeof value.retryable!=='boolean' || !(value.leaseExpiresAt===null || date(value.leaseExpiresAt)) ||
    !(value.lastError===null || (typeof value.lastError==='string' && /^activation_[a-z_]+$/.test(value.lastError)))) return null;
  return {id:value.id,applicationId:value.applicationId,applicationName:value.applicationName,clientId:value.clientId,
    applicationStatus:String(value.applicationStatus),status:value.status as ActivationJob['status'],attempt:Number(value.attempt),maxAttempts:Number(value.maxAttempts),
    configurationHash:value.configurationHash,reviewReference:value.reviewReference,requestedBy:value.requestedBy,createdAt:value.createdAt,
    updatedAt:value.updatedAt,lastError:value.lastError,retryable:value.retryable,leaseExpiresAt:value.leaseExpiresAt};
}
export function parseActivationJob(value: unknown): ActivationJob | null {
  return record(value) && value.contract===activationContract ? job(value.job) : null;
}
/** ADR 034: the automatic-activation switch and the private worker's last report. */
export type ActivationWorkerState = 'idle'|'running'|'paused'|'limited'|'not_set_up'|'iam_unavailable'|'not_running';
export interface ActivationAutomation {
  enabled: boolean; version: string; reference: string | null; changedAt: string | null;
  worker: { state: ActivationWorkerState; seenAt: string | null; hourlyLimit: number | null; runsLastHour: number };
}
const workerStates: ActivationWorkerState[] = ['idle','running','paused','limited','not_set_up','iam_unavailable','not_running'];
export function parseActivationAutomation(value: unknown): ActivationAutomation | null {
  if(!record(value) || typeof value.enabled!=='boolean' || typeof value.version!=='string' || !/^(0|[1-9][0-9]{0,17})$/.test(value.version) ||
    !(value.reference===null || text(value.reference)) || !(value.changedAt===null || date(value.changedAt)) || !record(value.worker)) return null;
  const w=value.worker;
  if(!workerStates.includes(w.state as ActivationWorkerState) || !(w.seenAt===null || date(w.seenAt)) ||
    !(w.hourlyLimit===null || (Number.isSafeInteger(w.hourlyLimit) && Number(w.hourlyLimit)>=1 && Number(w.hourlyLimit)<=60)) ||
    !Number.isSafeInteger(w.runsLastHour) || Number(w.runsLastHour)<0) return null;
  return {enabled:value.enabled,version:value.version,reference:value.reference as string|null,changedAt:value.changedAt as string|null,
    worker:{state:w.state as ActivationWorkerState,seenAt:w.seenAt as string|null,hourlyLimit:w.hourlyLimit as number|null,runsLastHour:Number(w.runsLastHour)}};
}
/** What an operator needs to know about automatic activation right now, in one line. */
export function automationSummary(a: ActivationAutomation): {tone:'success'|'warning'|'neutral';label:string;detail:string} {
  if(!a.enabled) return {tone:'neutral',label:'Off',detail:'Queued jobs wait. Turn automatic activation on to run them.'};
  switch(a.worker.state){
    case 'idle': return {tone:'success',label:'On',detail:'Queued jobs start within about 15 seconds.'};
    case 'running': return {tone:'success',label:'On, activating now',detail:'A job is running. Its result appears below.'};
    case 'paused': return {tone:'warning',label:'Starting',detail:'The worker has not picked up the new setting yet. Check again in a few seconds.'};
    case 'limited': return {tone:'warning',label:'On, hourly limit reached',detail:`The worker has run ${a.worker.runsLastHour} jobs in the last hour, its limit. Queued jobs start when the hour rolls over.`};
    case 'not_set_up': return {tone:'warning',label:'Not set up',detail:'The worker has no sign-in credential. Remove ACTIVATION_WORKER_ENABLED=false for this deployment in Dokploy, or redeploy to create one.'};
    case 'iam_unavailable': return {tone:'warning',label:'Cannot reach the sign-in service',detail:'The worker could not sign in with its service account. Queued jobs wait and no attempt is spent. Check the sign-in service and the worker credential.'};
    default: return {tone:'warning',label:'Worker not running',detail:'The activation worker has not reported recently. Queued jobs wait until it runs. Check the activation-worker service in Dokploy.'};
  }
}
export function parseActivationJobs(value: unknown, expected?: ActivationQueueQuery): {jobs:ActivationJob[];nextCursor:string|null;automation:ActivationAutomation|null}|null {
  if(!record(value) || value.contract!==activationContract || !Array.isArray(value.jobs) || value.jobs.length>25 ||
    !(value.nextCursor===null || adminUuid(value.nextCursor))) return null;
  if (expected && !activationQueueFiltersMatch(value.filters, expected)) return null;
  const jobs: ActivationJob[]=[];
  for(const row of value.jobs){
    const parsed=job(row);if(!parsed)return null;
    if (expected && ((expected.status && parsed.status !== expected.status) ||
        (expected.applicationId && parsed.applicationId !== expected.applicationId) ||
        (expected.after && parsed.id.toLowerCase() <= expected.after) ||
        (jobs.length > 0 && parsed.id.toLowerCase() <= jobs.at(-1)!.id.toLowerCase()))) return null;
    jobs.push(parsed);
  }
  if (expected && value.nextCursor !== null && (jobs.length !== 25 || value.nextCursor !== jobs.at(-1)?.id)) return null;
  const automation=value.automation===undefined?null:parseActivationAutomation(value.automation);
  if(value.automation!==undefined && !automation) return null;
  return {jobs,nextCursor:value.nextCursor,automation};
}
export const activationStatus = (status: ActivationJob['status']) => ({queued:'Queued',running:'Running',succeeded:'Succeeded',failed:'Failed'})[status];
export const activationErrors: Record<string,string> = {
  activation_review_required:'A current independent approval is required. Renew domain proof and review before requesting activation.',
  activation_authority_changed:'The requester or reviewer authority changed. A fresh authorized request and, where needed, review are required.',
  activation_requester_unavailable:'The original activation requester no longer has current authority.',
  activation_configuration_changed:'The application changed. Review the current configuration and request a new activation.',
  activation_application_unavailable:'The application is not eligible for this activation request.',
  activation_dns_unavailable:'Current domain proof could not be confirmed. Correct or restore proof before retrying.',
  activation_iam_configuration_mismatch:'The existing authentication client differs from the reviewed configuration. A private operator must investigate.',
  activation_private_service_unavailable:'The private activation service could not complete the check. Inspect this job’s current retry eligibility.',
  activation_credential_unavailable:'The private worker has no usable scoped credential. Check the activation worker’s status above before retrying.',
  activation_lease_lost:'This worker lost its claim. Inspect the current job before another attempt.',
  activation_attempts_exhausted:'The attempt limit was reached. A private operator must investigate before further work.',
  activation_attempt_changed:'The job changed while this page was open. Refresh its current status.',
  activation_retry_unavailable:'This job cannot be retried in its current state.',
};
export const activationNotices: Record<string,string> = {
  queued:'Private activation queued. The application stays inactive until the protected worker completes its checks.',
  retried:'Activation queued for another private check. Its current status is shown below.',
  existing:'An activation job already exists. Its current status is shown below; this request did not schedule another attempt.',
  unavailable:'The result could not be confirmed. Inspect the current job before repeating the request.',
  ...activationErrors,
};
