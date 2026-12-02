/** Email is an independent text channel, not an adapter/voice platform. */
export type EmailSecurity='tls'|'starttls';
export interface EmailConfig {
 enabled:boolean;smsForwardEnabled:boolean;smsCommandsEnabled:boolean;alertsEnabled:boolean;
 smtp:{host:string;port:number;security:EmailSecurity;username:string;from:string;recipients:string[]};
 pop3:{host:string;port:number;security:EmailSecurity;username:string;mailboxAddress:string;allowedSenders:string[];pollIntervalSec:number};
 alerts:{minSeverity:'warning'|'critical';reminderIntervalSec:number};
}
export interface EmailSecrets {smtpPassword:string|null;pop3Password:string|null;commandKey:string|null}
export interface EmailScope {installationId:string;epoch:string;keyId:string;revision:number}
export interface EmailSnapshot {scope:EmailScope;config:EmailConfig;secrets:EmailSecrets}
export interface EmailCapture extends EmailSnapshot {isCurrent():boolean;assertCurrent():void;signal:AbortSignal}
export type EmailReason='DISABLED'|'NOT_CONFIGURED'|'CONFIG_CHANGED'|'OWNERSHIP_LOST'|'AUTH_FAILED'|'TLS_FAILED'|'TRANSPORT_ERROR'|'PROTOCOL_ERROR'|'DEADLINE_EXCEEDED'|'UPSTREAM_REJECTED'|'UPSTREAM_ACCEPTED'|'UNKNOWN_RESULT'|'INTERRUPTED_BEFORE_HANDOFF'|'INTERRUPTED_AFTER_HANDOFF'|'COMMIT_UNKNOWN'|'UIDL_REQUIRED'|'MAILBOX_LIMIT'|'MAILBOX_INVALID'|'BASELINE_REQUIRED'|'COMMAND_REJECTED'|'READY'|'NOT_OBSERVED';
export type EmailOutcome='accepted'|'rejected'|'unknown'|'suppressed';
export type EmailStage='admission'|'handoff'|'settled'|'recovery';
export interface EmailResult {outcome:EmailOutcome;reason:EmailReason;stage:EmailStage;dispatched:boolean}
export interface EmailObservation {state:'disabled'|'unknown'|'ready'|'auth_failed'|'tls_failed'|'unavailable';reason:EmailReason;observedAt:number|null}
export interface EmailMailboxPublic {state:'uninitialized'|'ready'|'blocked';reason:EmailReason;observedAt:number|null}
export interface EmailHealth {smtp:EmailObservation;pop3:EmailObservation;mailbox:EmailMailboxPublic;delivery:'unobserved'}
export interface EmailReadback {schemaVersion:1;revision:number;scope:EmailScope;config:EmailConfig;secrets:{smtpPasswordSet:boolean;pop3PasswordSet:boolean;commandKeySet:boolean};health:EmailHealth}
export interface EmailForwardProjection {schemaVersion:1;state:'not_observed'|EmailOutcome;reason:EmailReason|null;stage:EmailStage|null;settledAt:string|null;noRetry:true}
export interface EmailIntent {epoch:string;revision:number;installationId:string}
export interface EmailCommand {installationId:string;epoch:string;keyId:string;requestId:string;issuedAt:number;expiresAt:number;deviceId:string;simId:string;to:string;body:string}
export interface GeneratedEmailCommand {requestId:string;expiresAt:number;to:string;subject:string;body:string}
export interface ParsedCommandMail {from:string;to:string;body:string}
export interface SmtpMessage {from:string;to:string[];subject:string;text:string;messageId:string}
export interface SmtpOptions {host:string;port:number;security:EmailSecurity;username:string;password:string;signal?:AbortSignal;assertCurrent():void;beforeHandoff?():Promise<void>;timeoutMs?:number}
export interface Pop3Options {host:string;port:number;security:EmailSecurity;username:string;password:string;signal?:AbortSignal;assertCurrent():void;timeoutMs?:number}
export interface Pop3Item {number:number;uidl:string;size?:number}
export interface Pop3Session {list():Promise<Pop3Item[]>;retrieve(number:number):Promise<Buffer>;close():Promise<void>}
export interface EmailTransports {send(options:SmtpOptions,message:SmtpMessage):Promise<EmailResult>;checkSmtp(options:SmtpOptions):Promise<EmailObservation>;openPop3(options:Pop3Options):Promise<Pop3Session>}
export const emailReasons:readonly EmailReason[]=['DISABLED','NOT_CONFIGURED','CONFIG_CHANGED','OWNERSHIP_LOST','AUTH_FAILED','TLS_FAILED','TRANSPORT_ERROR','PROTOCOL_ERROR','DEADLINE_EXCEEDED','UPSTREAM_REJECTED','UPSTREAM_ACCEPTED','UNKNOWN_RESULT','INTERRUPTED_BEFORE_HANDOFF','INTERRUPTED_AFTER_HANDOFF','COMMIT_UNKNOWN','UIDL_REQUIRED','MAILBOX_LIMIT','MAILBOX_INVALID','BASELINE_REQUIRED','COMMAND_REJECTED','READY','NOT_OBSERVED'];
export const defaultEmailConfig=():EmailConfig=>({enabled:false,smsForwardEnabled:false,smsCommandsEnabled:false,alertsEnabled:false,smtp:{host:'',port:465,security:'tls',username:'',from:'',recipients:[]},pop3:{host:'',port:995,security:'tls',username:'',mailboxAddress:'',allowedSenders:[],pollIntervalSec:60},alerts:{minSeverity:'warning',reminderIntervalSec:1800}});
export const emptyEmailHealth=():EmailHealth=>({smtp:{state:'disabled',reason:'DISABLED',observedAt:null},pop3:{state:'disabled',reason:'DISABLED',observedAt:null},mailbox:{state:'uninitialized',reason:'BASELINE_REQUIRED',observedAt:null},delivery:'unobserved'});
