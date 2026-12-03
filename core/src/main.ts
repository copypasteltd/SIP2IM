import { QqText } from './channels/qq-text.js';
import {EmailConfigStore} from './email/config.js';
import {authenticateEmailSession} from './email/auth.js';
import {EmailRepository} from './email/repo.js';
import {EmailRuntime} from './email/runtime.js';
import {registerEmailRoutes} from './email/routes.js';
import {sendAuthorizedEmailSms} from './email/dispatch-authority.js';
import { PairingService } from './channels/pairing-service.js';
import { PairingRepository } from './channels/pairing-repo.js';
import { describeOverlay, platformConfigPath, readPlatformOverlay } from './config/platforms.js';
import { CallBridge } from './calls/call-bridge.js';
import { normalizeNumber } from './sms/create.js';
import { callRecords } from './calls/call-records.js';
import { registerPlatformConfig } from './channels/platform-config-routes.js';
import { sweepRetention } from './records/retention.js';
import { WebSocketServer } from 'ws';
import { websocketServerCloser } from './ws-server-close.js';
import { wireSessionSocket } from './ws-session-wiring.js';
import { Lifecycle } from './lifecycle.js';
import { runWithSignals } from './signal-handling.js';
import { acquireCoreOwnership } from './db/ownership.js';
import { TrackedInterval } from './tracked-interval.js';
import { MediaTransport } from './media/transport.js';
import { accessConfig, ConfigLoadError, loadConfig } from './config/load.js';
import { AccessRepository, accountUsable } from './access/repo.js';
import { AccessSessions } from './access/sessions.js';
import { registerAccessRoutes } from './access/routes.js';
import { ApiCallRecords } from './access/records.js';
import { ApiSmsRepository } from './access/api-sms.js';
import { SmppServer } from './smpp/server.js';
import { SipAccess } from './sip/sip-access.js';
import { CallRecorder } from './media/recorder.js';
import { registerRecordingRoutes } from './access/recordings.js';
import { verifyPassword } from './auth/service.js';
import { createPool,transaction } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { AuthService,tokenHash } from './auth/service.js';
import { PgAuthRepository } from './auth/repo.js';
import { BindingRepository } from './devices/binding.js';
import { createServer } from './http/server.js';
import { registerStaticWeb } from './http/static-web.js';
import { DeviceSessions } from './ws-device/session.js';
import { AdminSessions } from './ws-admin/session.js';
import { AdminHub } from './ws-admin/hub.js';
import { DeviceStatusRepository } from './devices/repo.js';
import { DeviceHealthAlerts } from './devices/health-alerts.js';
import { DeviceProtocolAlerts } from './devices/protocol-alerts.js';
import type { AlertEvent } from './alerts/episodes.js';
import { DeviceEvents } from './devices/events.js';
import {makeDeviceEventProducer,type DeviceEventEnvelope} from './devices/event-producer.js';
import { DeviceAdminRepository } from './devices/admin-repo.js';
import { createDeviceAdminOperations } from './devices/admin-operations.js';
import { SimRepository } from './devices/sim-repo.js';
import { DeviceDetailRepository } from './devices/detail-repo.js';
import { readShizukuConfig, registerShizukuReport, setShizukuAutostart } from './devices/shizuku-report.js';
import { DeviceCommands } from './ws-device/commands.js';
import { SmsDispatcher } from './sms/dispatch.js';
import { SimRateLimiter } from './sms/state.js';
import { SmsRepository } from './sms/repo.js';
import { SmsAttemptRepository } from './sms/attempt-repo.js';
import {failRevokedTelegramSms,sendAuthorizedTelegramSms} from './sms/telegram-command-authority.js';
import { IncomingSmsOutbox } from './sms/incoming-outbox.js';
import { SmsQueueRepository,type DispatchRecord } from './sms/queue-repo.js';
import { SmsCreateRepository } from './sms/create.js';
import { SmsIdempotencyRepository } from './sms/idempotency.js';
import { SmsRateRuntime } from './sms/rate-runtime.js';
import { transactionOutcome } from './settings/transaction-outcome.js';
import { SmsMaintenanceInvalidation } from './sms/maintenance-invalidation.js';
import { SmsHistory } from './sms/history.js';
import { SmsHistoryOptions } from './sms/history-options.js';
import { SettingsRepository } from './settings/repo.js';
import { DeviceConfigSync } from './settings/device-config.js';
import { SettingsService } from './settings/service.js';
import { ChannelRepository } from './channels/repo.js';
import { AdapterRuntime } from './channels/adapter-runtime.js';
import { BusinessHealthStore } from './channels/business-health.js';
import { AdapterAdmissionRejected } from './channels/adapter-manager.js';
import { LoginOperationRepository, PersistentLoginOperations } from './channels/login-persistent.js';
import {admittedLoginTransport} from './channels/login-admission.js';
import {QqAutoRecovery} from './channels/qq-auto-recovery.js';
import { registerChannelRoutes, type PairingIssuer } from './channels/routes.js';
import {TelegramPairingAccountUnavailable,TelegramPairingStore} from './channels/telegram-pairing-store.js';
import {TelegramSmsCommandStore} from './channels/telegram-sms-command.js';
import {TelegramSmsFeedback,TelegramSmsFeedbackAdmissionRejected} from './channels/telegram-sms-feedback.js';
import {TelegramNotifications} from './channels/telegram-notifications.js';
import { registerChannelControlRoutes } from './channels/control-routes.js';
import { CallReadRepository } from './calls/read-repo.js';
import { RejectIntentWorker } from './calls/device-events.js';
import { reconcileCalls } from './calls/reconcile.js';
import { CallFailureAlerts } from './calls/failure-alerts.js';
import { registerSettingsPut } from './settings/routes.js';
import { registerOperations } from './http/operations.js';
import { registerWebCallRoutes } from './http/web-calls.js';
import { PgWebCallStore } from './calls/web-call-store.js';
import { WebReservationMaintenance } from './calls/web-reservations.js';
import { WebCalls } from './calls/web-calls.js';
import { DashboardRepository } from './dashboard/repo.js';
import { DashboardService } from './dashboard/service.js';
import { registerDashboardRoute } from './dashboard/routes.js';
import { registerDashboardSeries } from './dashboard/series.js';
import { registerDeviceOverview } from './devices/overview.js';
const lifecycle = new Lifecycle();
const transportLifecycle = new Lifecycle();
let closeApp: (() => Promise<void>) | undefined;
let ownershipLost = false;
let shutdownWatchdog: ReturnType<typeof setTimeout> | undefined;
const watchShutdown = () => {
  shutdownWatchdog ??= setTimeout(() => {
    process.exit(1);
  }, 30_000);
};
const outcome = await runWithSignals(process, async (stopping, requestStop) => {
  stopping.addEventListener('abort', watchShutdown, { once: true });
const config = await loadConfig(process.env.VOIPGW_CONFIG ?? '/etc/voip-gateway/config.toml').catch(error=>{
  if (error instanceof ConfigLoadError) {
    /* no diagnostic output (D08); non-zero exit only */
  }
  throw error;
});
if (stopping.aborted) return;
const ownership = await acquireCoreOwnership(config.database, () => {
  ownershipLost = true;
  requestStop();
}, undefined, 5_000, 2_000);
// The pool and all protected work drain before the lock session can close.
lifecycle.defer(() => ownership.close(), { requiresCriticalSuccess: true });
if (stopping.aborted) return;
const assertAdmission = (): void => {
  ownership.assertHeld();
  if (stopping.aborted) throw new Error('Core is stopping');
};
assertAdmission();
const pool = createPool(config.database);
lifecycle.defer(()=>pool.end(),{critical:true,requiresCriticalSuccess:true});
await migrate(pool, process.env.VOIPGW_MIGRATIONS ?? 'core/migrations', assertAdmission);
if (stopping.aborted) return;
const shizuku = readShizukuConfig(process.env.VOIPGW_SHIZUKU_DEVICE_MAP, process.env.VOIPGW_SHIZUKU_REPORT_TOKEN);
const telegramConfig=config.adapters.telegram;
const telegramTextAccount=telegramConfig.enabled && telegramConfig.text_enabled===true &&
  telegramConfig.session_mode==='persistent' && telegramConfig.account_id!==undefined ? String(telegramConfig.account_id) : null;
const telegramForward=telegramTextAccount!==null && telegramConfig.sms_forward_enabled===true;
const telegramAlertPush=telegramTextAccount!==null && telegramConfig.alert_push_enabled===true;
const auth=new AuthService(new PgAuthRepository(pool));const binding=new BindingRepository(pool);const status=new DeviceStatusRepository(pool);const deviceAdmin=new DeviceAdminRepository(pool);const smsCreate=new SmsCreateRepository(pool);const simRepo=new SimRepository(pool);const smsHistory=new SmsHistory(pool);const smsHistoryOptions=new SmsHistoryOptions(pool);const settingsRepo=new SettingsRepository(pool);const channels=new ChannelRepository(pool);const calls=new CallReadRepository(pool);const deviceDetail=new DeviceDetailRepository(pool, deviceAdmin, shizuku?.devices);
let adapterRuntime: AdapterRuntime | undefined;
const telegramPairing=telegramTextAccount===null ? null : new TelegramPairingStore(pool);
const telegramSms=telegramPairing && telegramConfig.sms_commands_enabled===true ? new TelegramSmsCommandStore(pool) : null;
const telegramSmsFeedback=telegramSms ? new TelegramSmsFeedback(pool) : null;
const emailStore=new EmailConfigStore(pool,{assertOwnership:()=>ownership.assertHeld()});
await emailStore.init();
lifecycle.defer(()=>emailStore.drain(),{critical:true});
const emailRepo=new EmailRepository(pool,{assertOwnership:()=>ownership.assertHeld()});
let emailRuntime:EmailRuntime|undefined;
const qqAccount=describeOverlay(await readPlatformOverlay(platformConfigPath(process.env.VOIPGW_CONFIG ?? '/etc/voip-gateway/config.toml')).catch(()=>({telegram:{},qq:{}}))).qq;
const events=new DeviceEvents(pool,{telegramForwardAccount:telegramForward?telegramTextAccount??undefined:undefined,qqForwardIntent:()=>{if(!config.adapters.qq.enabled||!qqAccount.smsForwardEnabled)return null;return adapterRuntime?.qqForwardIntentScope()??{suppressedReason:'not_ready'};},emailForwardIntent:()=>{const capture=emailStore.capture();if(!capture?.config.enabled||!capture.config.smsForwardEnabled)return null;const {installationId,epoch,revision}=capture.scope;return {installationId,epoch,revision};}});
const qqPairing=new PairingService(new PairingRepository(pool));
const qqReady=()=>config.adapters.qq.enabled && adapterRuntime?.manager.accountReadback('qq')==='logged_in';
const pairingPort:PairingIssuer|undefined={
  available:platform=>platform==='qq' ? qqReady() : telegramPairing!==null && adapterRuntime?.captureTelegramText()!=null,
  issue:async(platform,authority)=>{
    if(platform==='qq'){ if(!qqReady())throw new TelegramPairingAccountUnavailable(); assertAdmission(); return qqPairing.issue('qq'); }
    if(!telegramPairing)throw new TelegramPairingAccountUnavailable();
    const attachment=platform==='telegram'?adapterRuntime?.captureTelegramText():null;
    if(!attachment)throw new TelegramPairingAccountUnavailable();
    const admit=()=>{
      assertAdmission();
      if(!attachment.isCurrent())throw new TelegramPairingAccountUnavailable();
    };
    return telegramPairing.issue(attachment.accountId,admit,authority);
  },
};
let webCalls: WebCalls | undefined;
let smsRateRuntime: SmsRateRuntime | undefined;
const deviceOperations=createDeviceAdminOperations({update:(id,patch,authority)=>deviceAdmin.update(id,patch,authority),revoke:async(id,authority)=>{const result=await deviceAdmin.revoke(id,authority,assertAdmission);if(result==='revoked')invalidateDevice(id);return result;},get:id=>deviceAdmin.get(id),revokeSession:(id,code)=>sessions.revoke(id,code),revokeMedia:id=>media.revokeDevice(id)});
const listChannels = () => channels.listWithFeatures({
  adapterEnabled: { qq: config.adapters.qq.enabled, telegram: telegramConfig.enabled },
  telegram: { accountId: telegramTextAccount, textEnabled: telegramConfig.text_enabled === true,
    smsCommandsEnabled: telegramConfig.sms_commands_enabled === true,
    smsForwardEnabled: telegramConfig.sms_forward_enabled === true, alertPushEnabled: telegramConfig.alert_push_enabled === true },
  qq: { smsCommandsEnabled: qqAccount.smsCommandsEnabled, smsForwardEnabled: qqAccount.smsForwardEnabled },
  observeAdapter: platform => adapterRuntime?.observeAdapter(platform),
  captureQqText: () => adapterRuntime?.captureQqText() ?? null,
  businessHealthCurrent: platform => adapterRuntime?.businessHealthCurrent(platform) ?? null,
  captureTelegramText: (requireSms, notificationKind) => adapterRuntime?.captureTelegramText(requireSms, notificationKind) ?? null,
});
const app=createServer({inspectSmsIdempotency:key=>new SmsIdempotencyRepository(pool).find(key),login:(u,p)=>auth.login(u,p),authenticate:t=>auth.authenticate(t),admin:async id=>{const r=await pool.query('SELECT username,locale FROM admin WHERE id=$1',[id]);return (r.rows[0] as {username:string;locale:string}|undefined)??null;},logout:async token=>{await pool.query('DELETE FROM admin_session WHERE token_hash=$1',[tokenHash(token)]);adminSessions.revokeToken(token);webCalls?.revokeOwner(tokenHash(token).toString('hex'));},changePassword:async(u,o,n)=>{const changed=await auth.changePassword(u,o,n);if(changed){adminSessions.revokeAll();webCalls?.revokeAllOwners();}return changed;},setLocale:async(id,locale)=>{await pool.query('UPDATE admin SET locale=$2,updated_at=now() WHERE id=$1',[id,locale]);},createCode:()=>binding.createCode(),bind:i=>binding.bind(i),
  bindV2: (input, credentialHash) => binding.bindV2(input, credentialHash),
  listBindingCodes: cursor => binding.listCodes(cursor),
  cancelBindingCode: async recordId => {
    const result = await binding.cancelCode(recordId);
    if (result?.deviceId) invalidateDevice(result.deviceId);
    if (result?.deviceId && result.teardownPending) {
      await deviceOperations.teardownRevokedDevice(result.deviceId);
      await binding.markTeardownComplete(recordId);
      return { ...result, teardownPending: false };
    }
    return result;
  },
  liveness:()=>!stopping.aborted,readiness:async()=>{if(stopping.aborted)return false;try{ownership.assertHeld();await pool.query('SELECT 1');ownership.assertHeld();return !stopping.aborted;}catch{return false;}},
  health:async()=>{try{await pool.query('SELECT 1');return true;}catch{return false;}},adapterHealth:()=>({qq:adapterRuntime?.manager.status('qq')??'unknown',telegram:adapterRuntime?.manager.status('telegram')??'unknown'}),getSettings:()=>settings.get(),listChannels,listCalls:f=>calls.list(f),callDetail:id=>calls.detail(id),callSummary:id=>calls.summary(id),callEvents:(id,limit,cursor)=>calls.eventPage(id,limit,cursor),listSms:f=>smsHistory.list(f),findSmsThread:identity=>smsHistory.findThread(identity),historyDevices:f=>smsHistoryOptions.devices(f),historySims:f=>smsHistoryOptions.sims(f),listThreads:(id,limit,cursor)=>smsHistory.threads(id,limit,cursor),createSms:async(key,simId,to,body)=>{const result=await smsCreate.create(key,simId,to,body);if(result&&!result.conflict)smsRateRuntime?.request(result.deviceId);return result;},
  setSimNumber:async(id,number,kind,expectedNumber,authority)=>{
    const result=await simRepo.setNumber(id,number,kind,expectedNumber,authority);
    if(result&&typeof result==='object'&&'deviceId' in result&&typeof result.deviceId==='string')invalidateDevice(result.deviceId);
    return result;
  },
  reviewSim:async(id,authority)=>{
    if(!await simRepo.review(id,authority))return null;
    // Preserve the existing response readback after committing the review and audit.
    const row=await pool.query<{device_id:string}>('SELECT device_id FROM sim WHERE id=$1 AND retired_at IS NULL',[id]);
    const deviceId=row.rows[0]?.device_id;
    if(!deviceId)return null;
    invalidateDevice(deviceId);
    const device=await deviceAdmin.get(deviceId) as {sims:{id:string}[]}|null;
    return device?.sims.find(s=>s.id===id)??null;
  },
  probeDevice:async id=>{const r=await pool.query('SELECT online,enabled,paused FROM device WHERE id=$1 AND revoked_at IS NULL',[id]);const d=r.rows[0] as {online:boolean;enabled:boolean;paused:boolean}|undefined;if(!d)return 'DEVICE_OFFLINE';if(!d.enabled||d.paused)return 'DEVICE_DISABLED';if(!d.online)return 'DEVICE_OFFLINE';try{assertAdmission();const ack=await commands.send(id,'probe.run',{items:['smsSend','smsReceive','dial','answer','hangup','dtmf','downlink','uplink','earlyMedia']});if(ack.ok)return 'ok';switch(ack.error){case 'CAPABILITY_UNSUPPORTED':case 'CONFLICT':case 'BAD_MESSAGE':case 'DEVICE_OFFLINE':case 'DEVICE_DISABLED':case 'SMS_PERMISSION_MISSING':case 'TIMEOUT_UNKNOWN':return ack.error;default:return 'INTERNAL';}}catch{return 'TIMEOUT_UNKNOWN';}},listDevices:f=>deviceAdmin.page(f),deviceDetail:id=>deviceDetail.get(id),revokeDevice:(id,authority)=>deviceOperations.revokeDevice(id,authority),updateDevice:async(id,patch,authority)=>{const result=await deviceOperations.updateDevice(id,patch,authority);if(result&&!(typeof result==='object'&&'error' in result))invalidateDevice(id);return result;},publicHost:config.server.public_host,port:config.server.port});
closeApp=()=>app.close();
registerEmailRoutes(app,emailStore,{authenticate:t=>authenticateEmailSession(pool,t),assertAdmission,generate:(input,capture)=>{if(!emailRuntime)throw new Error("EMAIL_UNAVAILABLE");return emailRuntime.generate(input,capture);},check:capture=>{if(!emailRuntime)throw new Error("EMAIL_UNAVAILABLE");return emailRuntime.check(capture);}});
registerPlatformConfig(app, {
  authenticate: token => auth.authenticate(token),
  mainConfigPath: process.env.VOIPGW_CONFIG ?? '/etc/voip-gateway/config.toml',
  // Restart to apply: a graceful stop exits 0 and the service manager starts the Core again.
  onSaved: () => { setTimeout(() => process.kill(process.pid, 'SIGTERM'), 300).unref(); },
});
const access = accessConfig(config);
const accessRepo = new AccessRepository(pool);
const accessSessions = new AccessSessions();
const apiRecords = new ApiCallRecords(pool);
const apiSms = new ApiSmsRepository(pool);
const accessChanged = new Set<() => void>();
registerAccessRoutes(app, {
  authenticate: token => auth.authenticate(token), repo: accessRepo, sessions: accessSessions, records: apiRecords,
  info: { host: access.host, smppPort: access.smpp_port, sipPort: access.sip_port, rtpStart: access.rtp_start, rtpEnd: access.rtp_end,
    realm: access.sip_realm, smppEnabled: access.smpp_enabled, sipEnabled: access.sip_enabled },
  onChanged: () => { for (const listener of accessChanged) listener(); },
  diagnostics: async () => ({ bridge: callBridge?.diagnostics() ?? [], sip: await sipAccessRef.current?.diagnostics() ?? [] }),
});
const sipAccessRef: { current: SipAccess | undefined } = { current: undefined };
registerRecordingRoutes(app, { authenticate: token => auth.authenticate(token), pool, dir: access.recordings_dir });
const recorder = new CallRecorder(pool, access.recordings_dir, async () => (await accessRepo.settings()).recordingEnabled);
// An upgraded socket can keep the HTTP server open. Close the transports
// in preClose, then let Fastify await the remaining HTTP requests.
app.addHook('preClose', () => transportLifecycle.close());
app.addHook('onRequest', async (_request, reply) => {
  if (stopping.aborted) return reply.code(503).send({ error: { code: 'INTERNAL', message: 'INTERNAL', details: null } });
});
const smsAttempts = new SmsAttemptRepository(pool);
await smsAttempts.reconcile(assertAdmission);
if (stopping.aborted) return;
await reconcileCalls(pool, assertAdmission);
if (stopping.aborted) return;
const hub = new AdminHub(token => auth.authenticate(token));
lifecycle.defer(() => hub.stop(), { critical: true });
const notifyDevice = (id: string) => hub.publishLatest('device.updated', () => deviceAdmin.get(id));
// A read hint does not claim a particular field value or a surviving device row.
const invalidateDevice = (deviceId: string) => {
  if (!stopping.aborted) void hub.publish('device.invalidated', {deviceId}).catch(() => {});
};
const healthAlerts = new DeviceHealthAlerts(pool);
const callFailureAlerts = new CallFailureAlerts(pool);
const publishOperationalAlert = (type: AlertEvent['type'], data: unknown) =>
  stopping.aborted ? Promise.resolve() : hub.publish(type, data);
if (shizuku) {
  registerShizukuReport(app, shizuku, (id, report) =>
    setShizukuAutostart(pool, id, report, event => publishOperationalAlert(event.type, event.data)), () => !stopping.aborted);
}
const notifyAlert = (id: string) => hub.publishLatest('alert.raised', async () => {
  const result = await pool.query(`SELECT id,type,subject_type AS "subjectType",subject_id AS "subjectId",severity,state,detail,
    floor(extract(epoch from first_at)*1000)::double precision AS "firstAt",
    floor(extract(epoch from last_at)*1000)::double precision AS "lastAt",
    floor(extract(epoch from pushed_at)*1000)::double precision AS "pushedAt",
    floor(extract(epoch from resolved_at)*1000)::double precision AS "resolvedAt"
    FROM alert WHERE state='open' AND (type,subject_type) IN (('sms_ingestion_blocked','device'))
    AND detail->>'eventId' = $1 ORDER BY last_at DESC LIMIT 1`, [id]);
  return result.rows[0] ?? null;
});
const commands=new DeviceCommands(assertAdmission);
const deviceConfigSync = new DeviceConfigSync(async () => {
  const { heartbeatSec, botLocale } = await settingsRepo.get();
  return { heartbeatSec, locale: botLocale };
}, () => commands.configAttachments(), assertAdmission, () => app.log.warn('Device configuration readback failed'));
transportLifecycle.defer(() => deviceConfigSync.stop(), { critical: true });
const settings = new SettingsService({
  get: () => settingsRepo.get(),
  update: async (patch, expected, audit) => {
    try {
      const result = await settingsRepo.update(patch,expected,audit,assertAdmission);
      if (result.before.smsRatePerMin !== result.after.smsRatePerMin) smsRateRuntime?.changed(result.after.smsRatePerMin);
      if (result.before.heartbeatSec !== result.after.heartbeatSec || result.before.botLocale !== result.after.botLocale) deviceConfigSync.invalidate();
      return result;
    } catch (error) {
      const outcome = transactionOutcome(error);
      if (outcome && (Object.hasOwn(patch, 'heartbeatSec') || Object.hasOwn(patch, 'botLocale'))) deviceConfigSync.invalidate();
      if (Object.hasOwn(patch, 'smsRatePerMin')) {
        if (outcome === 'unknown') smsRateRuntime?.changed(undefined);
        else if (outcome === 'committed') {
          smsRateRuntime?.invalidate();
          void smsRateRuntime?.refresh();
        }
      }
      throw error;
    }
  },
}, {
  publish: value => hub.publish('settings.updated', value),
}, effect => app.log.error({ effect }, 'Settings effect failed'));
lifecycle.defer(() => settings.drain(), { critical: true });
registerSettingsPut(app,settings,t=>auth.authenticate(t));registerChannelRoutes(app,settings,channels,t=>auth.authenticate(t),pairingPort);registerOperations(app,pool,t=>auth.authenticate(t),assertAdmission);registerDashboardSeries(app,{pool,authenticate:t=>auth.authenticate(t)});registerDeviceOverview(app,{pool,authenticate:t=>binding.authenticate(t)});registerDashboardRoute(app,new DashboardService(new DashboardRepository(pool)),t=>auth.authenticate(t));const smsRepo=new SmsRepository(pool);
const smsQueue=new SmsQueueRepository(pool);
const maintenanceInvalidation=new SmsMaintenanceInvalidation(pool,(type,data)=>hub.publish(type,data));
transportLifecycle.defer(()=>maintenanceInvalidation.stop(),{critical:true});
const flushSmsTasks = () => {
  void maintenanceInvalidation.flush().catch(() => app.log.error('SMS task notification dispatch failed'));
};
const dispatcher=new SmsDispatcher({
  queued: id => smsQueue.queued(id,telegramSms ? adapterRuntime?.captureTelegramText(true)?.accountId??null : null),
  canCommand: id => smsQueue.canCommand(id),
  simState: (id, device) => smsQueue.simState(id, device),
  mark: async (id, from, to, error, task) => {
    const changed = await smsRepo.changeState(id, from, to, error, task);
    if (changed) flushSmsTasks();
    return changed;
  },
  prepare: task => {
    if(stopping.aborted)return null;
    const t=task as DispatchRecord;
    if(t.origin!=='admin'&&t.origin!=='command'&&t.origin!=='api'&&t.origin!=='email')return null;
    const emailCapture=t.origin==='email'?emailStore.capture():null;
    if(t.origin==='email'&&(!emailCapture||!emailCapture.config.enabled||!emailCapture.config.smsCommandsEnabled||!t.emailScope||t.emailScope.installationId!==emailCapture.scope.installationId||t.emailScope.epoch!==emailCapture.scope.epoch||t.emailScope.revision!==emailCapture.scope.revision))return null;
    const emailAuthority=emailCapture?{scope:emailCapture.scope,isCurrent:()=>{try{assertAdmission();emailCapture.assertCurrent();return true;}catch{return false;}}}:undefined;
    const attached=t.origin==='command' && telegramSms ? adapterRuntime?.captureTelegramText(true)??null : null;
    if(t.origin==='command'&&(!attached||attached.accountId!==t.telegramAccountId))return null;
    const scope=attached && {accountId:attached.accountId,isCurrent:()=>{
      try{assertAdmission();return attached.isCurrent();}catch{return false;}
    }};
    const transport=commands.prepareSms(t.deviceId,{taskId:t.id,subId:t.subId,slot:t.slot,to:t.to,body:t.body});
    if(!transport)return null;
    const identity={taskId:t.id,deviceId:t.deviceId,simId:t.simId,slot:t.slot,subId:t.subId,commandId:transport.commandId};
    const attempt=smsAttempts.prepare({...identity,origin:t.origin,telegram:scope??undefined,email:emailAuthority});
    return {
      ...attempt,
      ackDeadline: 'transport',
      send:scope ? (admit?:()=>void)=>{
        const finalWrite=()=>{assertAdmission();admit?.();if(!scope.isCurrent())throw new Error('Telegram SMS authority changed');};
        return sendAuthorizedTelegramSms(pool,identity,scope,finalWrite,()=>transport.send(finalWrite));
      } : emailAuthority ? (admit?:()=>void)=>{
        const finalWrite=()=>{assertAdmission();admit?.();if(!emailAuthority.isCurrent())throw new Error('Email SMS authority changed');};
        return sendAuthorizedEmailSms(pool,identity,emailAuthority,finalWrite,()=>transport.send(finalWrite));
      } : transport.send,
      claim: async () => {
        const claimed = await attempt.claim();
        if (claimed) flushSmsTasks();
        return claimed;
      },
      acknowledge: async ack => { await attempt.acknowledge(ack); flushSmsTasks(); },
      markUnknown: async () => { await attempt.markUnknown(); flushSmsTasks(); },
    };
  },
}, new SimRateLimiter());
stopping.addEventListener('abort', () => { void dispatcher.stop(); }, { once: true });
if (stopping.aborted) void dispatcher.stop();
transportLifecycle.defer(()=>dispatcher.stop(),{critical:true});
const activeSmsRateRuntime = new SmsRateRuntime({
  readRate: () => smsQueue.rate(),
  queuedDevices: after => smsQueue.queuedDevices(after,telegramSms ? adapterRuntime?.captureTelegramText(true)?.accountId??null : null),
  setRate: rate => dispatcher.setRate(rate),
  flush: (id, rate) => stopping.aborted ? Promise.resolve() : dispatcher.flush(id, rate),
  report: () => app.log.error('SMS scheduling failed'),
});
smsRateRuntime = activeSmsRateRuntime;
emailRuntime=new EmailRuntime({store:emailStore,repo:emailRepo,assertAdmission,wakeDevice:id=>smsRateRuntime?.request(id),publish:()=>hub.publish('sms.forward.updated',{platform:'email'},()=>!stopping.aborted)});
transportLifecycle.defer(()=>emailRuntime!.stop(),{critical:true});
stopping.addEventListener('abort',()=>{void emailRuntime?.stop();emailStore.stop();},{once:true});
await emailRuntime.start();
if(stopping.aborted)return;
stopping.addEventListener('abort', () => { void activeSmsRateRuntime.stop(); }, { once: true });
if (stopping.aborted) void activeSmsRateRuntime.stop();
transportLifecycle.defer(()=>activeSmsRateRuntime.stop(),{critical:true});
// External SMPP access (docs/20261201 §6): plain TCP, enabled by [access].smpp_enabled.
if (access.smpp_enabled) {
  const smpp = new SmppServer({ pool, repo: accessRepo, sessions: accessSessions, records: apiRecords, sms: apiSms,
    verifyPassword: (hash, password) => verifyPassword(hash, password), wake: deviceId => smsRateRuntime?.request(deviceId) });
  await smpp.listen(access.smpp_port, '0.0.0.0');
  transportLifecycle.defer(() => smpp.close(), { critical: true });
}
flushSmsTasks();
const incomingOutbox=new IncomingSmsOutbox(pool,(type,data,isCurrent)=>hub.publish(type,data,isCurrent),{
  stopping, assertOwnership: () => ownership.assertHeld(),
});
const flushIncoming=()=>{void incomingOutbox.flush().catch(()=>app.log.error('Incoming SMS notification dispatch failed'));};
transportLifecycle.defer(()=>incomingOutbox.stop(),{critical:true});
flushIncoming();
if(telegramPairing) await telegramPairing.recoverInterrupted(assertAdmission);
if(telegramSmsFeedback) await telegramSmsFeedback.recoverInterrupted(assertAdmission);
const telegramNotifications=new TelegramNotifications(pool,{
  accountId:telegramTextAccount,sms:telegramForward,alert:telegramAlertPush,
  capture:kind=>adapterRuntime?.captureTelegramText(false,kind)??null,
  admit:assertAdmission,assertOwnership:()=>ownership.assertHeld(),
  publish:kind=>hub.publish('telegram.notification.updated',{kind},()=>!stopping.aborted),
});
await telegramNotifications.recoverInterrupted();
if(stopping.aborted)return;
let callBridge: CallBridge | undefined;
let qqText: QqText | undefined;
const businessHealthStore=new BusinessHealthStore(pool,{ownsDatabase:()=>{try{ownership.assertHeld();return true;}catch{return false;}}});
await businessHealthStore.init();
const loginRepository=new LoginOperationRepository(pool);
await loginRepository.retireInterruptedQq(assertAdmission);
// A previously pending QR flow is continued by the new owner; no login or message result is inferred.
await pool.query("UPDATE channel SET qq_auto_recovery_key=NULL WHERE platform='qq' AND state='login_pending' AND business_health->>'authLatched'='true' AND NOT EXISTS(SELECT 1 FROM platform_login_operation WHERE platform='qq')");
assertAdmission();
const textRuntime=new AdapterRuntime({
  businessHealth:businessHealthStore,
  qqText: { accept: payload => qqText ? qqText.accept(payload) : Promise.resolve(false) },
  voice: { onCallState: (platform, state) => callBridge?.onPlatformState(platform, state), onAudio: (platform, channel, frame) => callBridge?.onPlatformAudio(platform, channel, frame) },
  repository: channels, adapters: config.adapters, stopping,
  telegramText:telegramPairing && telegramTextAccount!==null ? {
    accountId:telegramTextAccount,
    accept:(accountId,input,guard)=>telegramPairing.accept(accountId,input,()=>{assertAdmission();guard();}),
    acceptSms:telegramSms ? async(accountId,input,guard)=>{
      const accepted=await telegramSms.accept(accountId,input,()=>{assertAdmission();guard();});
      if(accepted&&!stopping.aborted){flushSmsTasks();void activeSmsRateRuntime.refresh();}
      return accepted;
    } : undefined,
  } : undefined,
  ownsDatabase: () => { try { ownership.assertHeld(); return true; } catch { return false; } },
  publish: (type, data, isCurrent) => hub.publish(type, data, isCurrent),
});
adapterRuntime=textRuntime;
transportLifecycle.defer(()=>textRuntime.close(),{critical:true});
await textRuntime.start();
if(stopping.aborted)return;
const adapterManager=textRuntime.manager;
if(telegramForward || telegramAlertPush){
  const notificationSends=new TrackedInterval(1000,[
    ()=>stopping.aborted?undefined:telegramNotifications.flush('sms'),
    ()=>stopping.aborted?undefined:telegramNotifications.flush('alert'),
  ],()=>app.log.error('Telegram notification handoff failed'));
  transportLifecycle.defer(()=>notificationSends.stop(),{critical:true});
}
if(telegramPairing){
  const flushPairingReply=async()=>{
    const attachment=textRuntime.captureTelegramText();
    if(!attachment)return;
    const current=()=>{
      assertAdmission();
      if(!attachment.isCurrent())throw new TelegramPairingAccountUnavailable();
    };
    let reply:Awaited<ReturnType<TelegramPairingStore['nextReply']>>;
    try { reply=await telegramPairing.nextReply(attachment.accountId,current); }
    catch(cause){ if(cause instanceof TelegramPairingAccountUnavailable || stopping.aborted)return; throw cause; }
    if(!reply)return;
    let result:'sent'|'failed'|'unknown'='unknown';
    try{
      if(stopping.aborted || !attachment.isCurrent())result='failed';
      else {
        const ack=await attachment.send(reply.userId,reply.text,assertAdmission);
        if(ack.ok)result='sent';
        else if(ack.error==='BAD_MESSAGE' || ack.error==='CHANNEL_UNAVAILABLE' || ack.error==='CAPABILITY_UNSUPPORTED')result='failed';
      }
    }catch(cause){if(cause instanceof AdapterAdmissionRejected)result='failed';}
    // Claims with missing outcomes are never returned to pending, even if shutdown interrupted the write.
    await telegramPairing.settleReply(reply.id,result,()=>ownership.assertHeld());
  };
  const pairingReplies=new TrackedInterval(1000,[flushPairingReply],()=>app.log.error('Telegram pairing reply dispatch failed'));
  transportLifecycle.defer(()=>pairingReplies.stop(),{critical:true});
}
if(telegramSmsFeedback){
  const flushSmsFeedback=async()=>{
    const attachment=textRuntime.captureTelegramText(true);
    if(!attachment)return;
    const current=()=>{
      assertAdmission();
      if(!attachment.isCurrent())throw new TelegramSmsFeedbackAdmissionRejected();
    };
    let reply:Awaited<ReturnType<TelegramSmsFeedback['nextReply']>>;
    try{
      await telegramSmsFeedback.capture(attachment.accountId,current);
      reply=await telegramSmsFeedback.nextReply(attachment.accountId,current);
    }catch(cause){
      if(cause instanceof TelegramSmsFeedbackAdmissionRejected || stopping.aborted)return;
      throw cause;
    }
    if(!reply)return;
    let state:'sent'|'failed'|'unknown'='unknown';
    try{
      const ack=await telegramSmsFeedback.sendReply(attachment.accountId,reply.id,current,
        ()=>attachment.send(reply.userId,reply.text,current));
      if(ack.ok)state='sent';
      else if(ack.error==='BAD_MESSAGE'||ack.error==='CHANNEL_UNAVAILABLE'||ack.error==='CAPABILITY_UNSUPPORTED')state='failed';
    }catch(cause){
      if(cause instanceof TelegramSmsFeedbackAdmissionRejected || cause instanceof AdapterAdmissionRejected)state='failed';
    }
    await telegramSmsFeedback.settleReply(reply.id,state,()=>ownership.assertHeld());
  };
  const smsFeedback=new TrackedInterval(1000,[flushSmsFeedback],()=>app.log.error('Telegram SMS feedback dispatch failed'));
  transportLifecycle.defer(()=>smsFeedback.stop(),{critical:true});
}
const assertAdapterAdmission = () => {
  try { assertAdmission(); }
  catch { throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'); }
};
const loginOperations = new PersistentLoginOperations(admittedLoginTransport(adapterManager,assertAdapterAdmission), loginRepository);
const qqAutoRecovery=new QqAutoRecovery({
  enabled:()=>config.adapters.qq.enabled&&!stopping.aborted,
  health:()=>businessHealthStore.current('qq'),
  transport:()=>adapterManager.status('qq')==='online'?adapterManager.qqForwardIntentScope():null,
  operationIdle:async()=>(await loginOperations.current('qq')).status==='idle',
  claim:async candidate=>{
    assertAdmission();
    const result=await pool.query("UPDATE channel SET qq_auto_recovery_key=$1 WHERE platform='qq' AND qq_auto_recovery_key IS DISTINCT FROM $1 AND business_health->>'authLatched'='true' AND business_health->>'accountId'=$2 AND business_health->'evidence'=$3::jsonb AND NOT EXISTS(SELECT 1 FROM platform_login_operation WHERE platform='qq') AND NOT EXISTS(SELECT 1 FROM call_session WHERE platform='qq' AND state NOT IN('ended','failed','unknown')) RETURNING platform",[candidate.key,candidate.accountId,JSON.stringify(candidate.evidence)]);
    assertAdmission();return result.rowCount===1;
  },
  releaseUnsentClaim:async candidate=>{
    assertAdmission();await businessHealthStore.discardUnsentRecovery('qq');
    await pool.query("UPDATE channel SET qq_auto_recovery_key=NULL WHERE platform='qq' AND qq_auto_recovery_key=$1 AND business_health->>'accountId'=$2 AND business_health->'evidence'=$3::jsonb AND (business_health->'recovery')='null'::jsonb AND NOT EXISTS(SELECT 1 FROM platform_login_operation WHERE platform='qq')",[candidate.key,candidate.accountId,JSON.stringify(candidate.evidence)]);
    assertAdmission();
  },
  execute:admit=>loginOperations.execute('qq','account.login',{},admit),admit:assertAdapterAdmission,
});
const qqRecoveryPoll=new TrackedInterval(1000,[()=>qqAutoRecovery.tick()],()=>app.log.error('QQ automatic recovery unavailable'));
transportLifecycle.defer(()=>qqAutoRecovery.stop(),{critical:true});
transportLifecycle.defer(()=>qqRecoveryPoll.stop(),{critical:true});
registerChannelControlRoutes(app, loginOperations, token => auth.authenticate(token), {
  loginStep: platform => stopping.aborted ? null : adapterManager.loginStep(platform),
  assertAdmission: assertAdapterAdmission,
});
const rejectWorker=new RejectIntentWorker(pool);
transportLifecycle.defer(()=>rejectWorker.stop(),{critical:true});
const sessions=new DeviceSessions({protocolAlerts:new DeviceProtocolAlerts(pool, assertAdmission, publishOperationalAlert),authenticate:t=>binding.authenticate(t),heartbeatSec:30,locale:'zh-CN',currentConfig:async()=>{const s=await settings.get();return {heartbeatSec:s.heartbeatSec,locale:s.botLocale};},commands,heartbeat:async(id,payload,ts)=>{const result=await status.heartbeat(id,payload as Record<string,unknown>,ts);if(!result.accepted || stopping.aborted)return;smsRateRuntime?.request(id);await notifyDevice(id);},onEvent:(id,event,context)=>stopping.aborted ? Promise.resolve(false) : makeDeviceEventProducer({handle:async(device,e)=>{const {outcome,snapshotProjected}=await events.handleWithProjection(device,e,context);if (snapshotProjected) invalidateDevice(device);if (outcome === 'inserted' && (e.type === 'call.incoming' || e.type === 'call.state')) {
    void callBridge?.onDeviceEvent(device, e).catch(() => {});
    void hub.publishLatest('call.updated', () => calls.summaryForEvent(e.id)).catch(() => {});
  }
  if (e.type === 'sms.received' && outcome === 'inserted') void qqText?.forward(e.id).catch(() => {});
  if (e.type === 'sms.received' && outcome === 'rejected') void notifyAlert(e.id).catch(() => {});return outcome;},incomingSms:flushIncoming,taskUpdated:async()=>flushSmsTasks(),
  snapshotCommitted: deviceId => {
    if (!stopping.aborted && context.isCurrent()) smsRateRuntime?.request(deviceId);
  },
})(id,event as DeviceEventEnvelope)});
const adminSessions=new AdminSessions(t=>auth.authenticate(t));
const stopSessions=async()=>{
  const results=await Promise.allSettled([Promise.resolve().then(()=>sessions.stop()),Promise.resolve().then(()=>adminSessions.stop())]);
  const errors=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected').map(result=>result.reason);
  if(errors.length)throw new AggregateError(errors,'session shutdown failed');
};
transportLifecycle.defer(stopSessions,{critical:true});
const ws=new WebSocketServer({noServer:true,maxPayload:65536});
const wsCloser=websocketServerCloser(ws);
transportLifecycle.defer(()=>wsCloser.wait(),{critical:true});
const media=new MediaTransport(t=>binding.authenticate(t),
 (_sessionId, _legId, event) => app.log.warn({ event }, 'Media leg diagnostic'));
const sipAccess = access.sip_enabled && access.ari_password && access.ami_password ? new SipAccess({
  pool, repo: accessRepo, sessions: accessSessions, records: apiRecords, sms: apiSms, bridge: () => callBridge,
  wake: deviceId => smsRateRuntime?.request(deviceId), realm: access.sip_realm, mediaPort: access.media_port,
  ari: { port: access.ari_port, user: access.ari_user, password: access.ari_password },
  ami: { port: access.ami_port, user: access.ami_user, password: access.ami_password },
  accountsFile: access.asterisk_etc + '/pjsip_accounts.conf',
}) : undefined;
const noSip = { ready: () => false, call: async () => ({ ok: false, error: 'unavailable' }), sendAudio: () => {} };
callBridge = new CallBridge({
  voicePlatform: async () => (await settings.get()).inboundPlatform,
  pairedUserId: async platform => (await pool.query<{id:string}>("SELECT platform_user_id AS id FROM paired_user WHERE platform=$1 AND revoked_at IS NULL LIMIT 1", [platform])).rows[0]?.id ?? null,
  voice: platform => platform === 'sip' ? (sipAccess ?? noSip) : textRuntime.voice(platform),
  inboundTarget: async (deviceId, slot) => slot === null || !sipAccess ? null : (await pool.query<{ userId: string; accountId: string }>(
    `SELECT c.login AS "userId",a.id AS "accountId" FROM sim s JOIN api_route r ON r.sim_id=s.id JOIN api_account a ON a.id=r.call_target_account_id
       JOIN api_credential c ON c.account_id=a.id AND c.kind='sip'
      WHERE s.device_id=$1 AND s.slot=$2 AND s.retired_at IS NULL AND a.enabled AND a.perm_call_in AND (a.expires_at IS NULL OR a.expires_at>now())`,
    [deviceId, slot])).rows[0] ?? null,
  cellAnswered: (platform, id) => { if (platform === 'sip') void sipAccess?.answer(id); },
  ended: call => { void sipAccess?.ended(call).catch(() => {}); },
  recording: callId => recorder.open(callId),
  capture: deviceId => commands.captureCallAttachment(deviceId),
  provisionDeviceLeg: (sessionId, legId, deviceId, current) => media.provision(sessionId, legId, { kind: 'device', deviceId, current }).leg,
  releaseLeg: (sessionId, legId) => { try { media.revoke(sessionId, legId); } catch { /* best effort */ } },
  normalize: raw => { const n = normalizeNumber(raw); return n?.kind === 'e164' ? n.number : null; },
  outboundTarget: async () => (await pool.query<{deviceId:string;simId:string;slot:number;subId:number|null}>(`SELECT d.id AS "deviceId",s.id AS "simId",s.slot,s.sub_id AS "subId"
    FROM setting x JOIN device d ON d.id=x.value #>> '{}' JOIN sim s ON s.id=d.default_sim_id
    WHERE x.key='default_device_id' AND d.enabled AND d.online AND NOT d.paused AND d.revoked_at IS NULL
      AND s.retired_at IS NULL AND s.state='ready'`)).rows[0] ?? null,
  records: callRecords(pool),
  notify: ({ kind, from }) => { void qqText?.notifyCall(kind, from).catch(() => {}); },
});
transportLifecycle.defer(()=>callBridge?.close(),{critical:true});
sipAccessRef.current = sipAccess;
if (sipAccess) {
  await sipAccess.start();
  accessChanged.add(() => { void sipAccess.sync(); });
  transportLifecycle.defer(() => sipAccess.stop(), { critical: true });
}
qqText = new QqText({
  pool, features: { smsCommands: qqAccount.smsCommandsEnabled, smsForward: qqAccount.smsForwardEnabled },
  capture: () => textRuntime.captureQqText(),
  currentScope:()=>textRuntime.qqForwardIntentScope(),
  assertAdmission, assertOwnership:()=>ownership.assertHeld(),
  publish:()=>hub.publish('sms.forward.updated',{platform:'qq'},()=>!stopping.aborted),
  createSms: (key, simId, to, body) => smsCreate.create(key, simId, to, body),
  wakeDevice: deviceId => smsRateRuntime?.request(deviceId),
  callCommand: payload => callBridge?.onCommand('qq', payload) ?? false,
});
await qqText.recoverInterrupted();
transportLifecycle.defer(()=>qqText!.stop(),{critical:true});
transportLifecycle.defer(async()=>{
  const errors:unknown[]=[];
  try { media.close(); } catch(error) { errors.push(error); }
  try { await media.drain(); } catch(error) { errors.push(error); }
  if(errors.length)throw new AggregateError(errors,'media shutdown failed');
},{critical:true});
// Configure only devices whose generation-bound control and bidirectional audio
// have been verified for the exact target installation. Default is disabled.
const verifiedVoice = new Set((process.env.VOIPGW_VERIFIED_WEB_CALL_DEVICE_IDS ?? '').split(',').map(value => value.trim()).filter(Boolean));
if ([...verifiedVoice].some(value => !/^dev_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value))) throw new Error('Invalid verified voice device ID');
const captureVoice = (deviceId: string) => {
  if (!verifiedVoice.has(deviceId) || stopping.aborted) return null;
  const attachment = commands.captureCallAttachment(deviceId);
  return attachment && { ...attachment, current: () => !stopping.aborted && attachment.current() };
};
const browserCalls = new WebCalls({
  store: new PgWebCallStore(pool), media, capture: captureVoice,
  summary: sessionId => calls.summary(sessionId),
  authorizeOwner: async hash => {
    if (stopping.aborted) return null;
    const r = await pool.query<{expiresAt: number}>(
      'SELECT floor(extract(epoch from expires_at)*1000)::double precision AS "expiresAt" FROM admin_session WHERE token_hash=$1 AND expires_at>clock_timestamp()',
      [Buffer.from(hash, 'hex')],
    );
    return stopping.aborted ? null : r.rows[0]?.expiresAt ?? null;
  },
  update: sessionId => { void hub.publishLatest('call.updated', () => calls.summary(sessionId)).catch(() => {}); },
  automatic: verifiedVoice.size > 0,
  reportFailure: () => app.log.error('Browser call state could not be reconciled'),
});
webCalls = browserCalls;
transportLifecycle.defer(() => browserCalls.stop(), { critical: true });
registerWebCallRoutes(app, {
  authenticate: token => auth.authenticate(token),
  available: () => [...verifiedVoice].filter(id => captureVoice(id) !== null),
  calls: browserCalls,
});
app.server.on('upgrade',(request,socket,head)=>{if(stopping.aborted){socket.destroy();return;}const url=request.url??'';const isMedia=url.split('?')[0]==='/ws/media';if(!isMedia && url!=='/ws/device' && url!=='/ws/admin'){socket.destroy();return;}ws.handleUpgrade(request,socket,head,connection=>{if(isMedia){const session=media.open(connection,url,request.headers.authorization);connection.on('message',(data,binary)=>{const bytes=Array.isArray(data)?Buffer.concat(data):data instanceof ArrayBuffer?Buffer.from(data):data;session.message(bytes,binary);});connection.on('close',()=>session.close());connection.on('error',()=>session.close());return;}wireSessionSocket(connection,()=>url==='/ws/admin' ? adminSessions.open(connection,token=>hub.add(connection,token),()=>hub.remove(connection)) : sessions.open(connection),()=>app.log.warn('WebSocket session transport error'));});});
// Stop workers while session messages can still deliver ACKs, then drain sessions.
// Earlier registrations also cover partial startup; request socket close before draining clients.
transportLifecycle.defer(stopSessions,{critical:true});
transportLifecycle.defer(()=>wsCloser.start(),{critical:true});
transportLifecycle.defer(()=>rejectWorker.stop(),{critical:true});
transportLifecycle.defer(()=>dispatcher.stop(),{critical:true});
const webReservations = new WebReservationMaintenance(pool);
const presence=new TrackedInterval(10000,[
  ()=>stopping.aborted ? undefined : sweepRetention(pool, assertAdmission),
  async()=>{if (!stopping.aborted) await apiRecords.purge((await accessRepo.settings()).recordRetentionDays);},
  async()=>{if (stopping.aborted) return; for (const id of await apiSms.dueScheduledDevices()) smsRateRuntime?.request(id);},
  async()=>{if (stopping.aborted) return; const usable = new Set((await accessRepo.list()).filter(a => accountUsable(a)).map(a => a.id)); accessSessions.enforce(id => usable.has(id));},
  ()=>stopping.aborted ? undefined : incomingOutbox.flush(),
  ()=>stopping.aborted ? undefined : telegramNotifications.suppressIneligible(),
  ()=>stopping.aborted ? undefined : telegramNotifications.planAlerts(),
  ()=>stopping.aborted ? undefined : rejectWorker.flush(),
  async()=>{if (!stopping.aborted && await smsQueue.expire()) flushSmsTasks();},
  async()=>{if (!stopping.aborted && await smsQueue.settleUnconfirmed()) flushSmsTasks();},
  async()=>{if (!stopping.aborted && await smsQueue.failRetired()) flushSmsTasks();},
  async()=>{if (telegramSms && !stopping.aborted && await failRevokedTelegramSms(pool,assertAdmission)) flushSmsTasks();},
  ()=>stopping.aborted ? undefined : activeSmsRateRuntime.refresh(),
  ()=>stopping.aborted ? undefined : maintenanceInvalidation.flush(),
  ()=>stopping.aborted ? undefined : deviceConfigSync.refresh(),
  () => webReservations.sweep(assertAdmission,
    sessionId => hub.publishLatest('call.updated', () => calls.summary(sessionId)), stopping),
  async () => {
    if (stopping.aborted) return;
    try { await callFailureAlerts.sweep(assertAdmission, publishOperationalAlert); }
    catch (error) { if (!stopping.aborted) throw error; }
  },
  async () => {
    if (stopping.aborted) return;
    const { offlineAfterSec } = await settings.get();
    assertAdmission();
    const offline = await status.markOffline(offlineAfterSec);
    const results = await Promise.allSettled([
      healthAlerts.sweep(offlineAfterSec, assertAdmission, (type, data) => hub.publish(type, data)),
      (async () => { for (const id of offline) { if (stopping.aborted) break; await notifyDevice(id); } })(),
    ]);
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'Device health tick failed');
  },
],()=>app.log.error('Presence interval task failed'));
transportLifecycle.defer(async()=>{
  const results=await Promise.allSettled([Promise.resolve().then(()=>activeSmsRateRuntime.stop()),Promise.resolve().then(()=>rejectWorker.stop()),Promise.resolve().then(()=>dispatcher.stop())]);
  const errors=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected').map(result=>result.reason);
  if(errors.length)throw new AggregateError(errors,'worker shutdown failed');
},{critical:true});
transportLifecycle.defer(()=>presence.stop(),{critical:true});
if (stopping.aborted) return;
assertAdmission();
if (process.env.SIP2IM_SERVE_WEB === '1') await registerStaticWeb(app, process.env.SIP2IM_WEB_ROOT ?? config.paths.web);
await app.listen({host:config.server.host,port:config.server.port});
if (!stopping.aborted) void activeSmsRateRuntime.refresh();
}, async () => {
  // A stuck external transport or HTTP handler must not keep the process
  // serving indefinitely after shutdown has been requested.
  watchShutdown();
  try {
    const errors: unknown[] = [];
    try { await closeApp?.(); } catch (error) { errors.push(error); }
    try { await transportLifecycle.close(); } catch (error) { errors.push(error); }
    // If transport/HTTP quiescence is uncertain, keep the lock until the
    // process exits. Do not release it while local work could still run.
    if (errors.length) throw new AggregateError(errors, 'Core transport shutdown failed');
    await lifecycle.close();
  } finally { clearTimeout(shutdownWatchdog); }
});
// No diagnostic output is written (D03/D08); a non-zero exit code is the only failure signal.
if (ownershipLost || outcome.startupFailed || outcome.cleanupFailed) {
  process.exitCode = 1;
  // A failed drain may retain the database lock and sockets. Terminating the
  // process prevents further local execution and lets PostgreSQL close them.
  if (outcome.cleanupFailed) process.exit(1);
}