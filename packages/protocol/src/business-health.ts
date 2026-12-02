import { z } from 'zod';
import { timestamp } from './device.js';

/** Fixed, credential-free business evidence. None of these types proves delivery. */
const identity = z.string().min(1).max(256).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value) && value !== '0');
export const businessScope = z.object({
  instanceId: z.string().uuid(), connectionId: z.string().uuid(), accountId: identity, authEpoch: z.string().uuid(),
}).strict();
/** Command IPC id, or the durable explicitly requested recovery operation UUID. */
export const businessOperationId = z.union([z.string().regex(/^ipc_[0-7][0-9A-HJKMNP-TV-Z]{25}$/), z.string().uuid()]);
export const businessReason = z.enum([
  'NONE', 'STARTUP_UNVERIFIED', 'STATUS_UNVERIFIED', 'QQ_AUTH_REQUIRED', 'API_CREDENTIALS',
  'PERMISSION_DENIED', 'RECIPIENT_REJECTED', 'RATE_LIMITED', 'UNSUPPORTED', 'TRANSPORT_ERROR',
  'PROTOCOL_ERROR', 'UNKNOWN_RESULT', 'UPSTREAM_ACCEPTED', 'AUTHENTICATION_PENDING',
  'AUTHENTICATION_COMPLETED', 'ACCOUNT_CHANGED', 'SCOPE_CHANGED', 'AUTH_LATCHED',
  'ADAPTER_UNAVAILABLE', 'PERSISTENCE_UNCONFIRMED', 'LEGACY_UNVERIFIED', 'POLICY_DISABLED',
  'RECOVERY_UNCONFIRMED', 'DEADLINE_EXCEEDED',
]);
export const businessAuthentication = z.enum(['unknown', 'reauth_required', 'needs_revalidation', 'recently_accepted']);
export const businessContext = z.object({version: z.literal(1), scope: businessScope, operationId: businessOperationId}).strict();
export const businessHealthObservation = businessContext.extend({
  sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), observedAt: timestamp,
  source: z.enum(['startup', 'status_probe', 'kernel_response', 'reauthentication', 'upstream_acceptance']),
  authentication: businessAuthentication, reason: businessReason,
  /** Only on an explicit public fresh-QR recovery: false=observed logged out; true=new authentication completed. */
  publicFreshQr: z.boolean().optional(), kernelResult: z.number().int().min(-2147483648).max(2147483647).optional(),
}).strict();
export const businessResult = businessContext.extend({
  outcome: z.enum(['accepted', 'rejected', 'unknown', 'suppressed']),
  errorClass: z.enum(['none', 'auth_required', 'api_credentials', 'permission_denied', 'recipient_rejected', 'rate_limited', 'unsupported', 'transport', 'protocol', 'unknown']),
  stage: z.enum(['local_admission', 'http', 'onebot', 'kernel_response', 'upstream_acceptance']),
  dispatch: z.enum(['none', 'maybe', 'accepted']), reason: businessReason,
  httpStatus: z.number().int().min(100).max(599).optional(),
  retcode: z.number().int().min(-2147483648).max(2147483647).optional(),
  kernelResult: z.number().int().min(-2147483648).max(2147483647).optional(),
  upstreamMessageId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
}).strict().refine(value => value.outcome !== 'accepted' || (value.errorClass === 'none' && value.stage === 'upstream_acceptance' && value.dispatch === 'accepted' && value.upstreamMessageId !== undefined), {message: 'accepted requires upstream acceptance'})
  .refine(value => value.outcome !== 'suppressed' || (value.stage === 'local_admission' && value.dispatch === 'none'), {message: 'suppressed requires no handoff'});
export type BusinessScope = z.infer<typeof businessScope>;
export type BusinessContext = z.infer<typeof businessContext>;
export type BusinessHealthObservation = z.infer<typeof businessHealthObservation>;
export type BusinessResult = z.infer<typeof businessResult>;
export type BusinessReason = z.infer<typeof businessReason>;
