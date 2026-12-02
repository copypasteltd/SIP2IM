import { readFile } from 'node:fs/promises';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { mergePlatformOverlay, platformConfigPath, readPlatformOverlay } from './platforms.js';
const port = z.number().int().min(1).max(65535);
const adapter = z.object({ enabled: z.boolean(), socket: z.string().min(1) });
const telegram = adapter.extend({
  api_id:z.number().nonnegative().refine(Number.isInteger),api_hash:z.string(),
  text_enabled:z.boolean().optional(),sms_commands_enabled:z.boolean().optional(),
  sms_forward_enabled:z.boolean().optional(),alert_push_enabled:z.boolean().optional(),session_mode:z.enum(['memory','persistent']).optional(),
  account_id:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).superRefine((value,ctx)=>{
  if(value.text_enabled===true&&(value.session_mode!=='persistent'||value.account_id===undefined))
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['text_enabled'],message:'Text requires a pinned persistent account'});
  if(value.sms_commands_enabled===true&&(!value.enabled||value.text_enabled!==true||value.session_mode!=='persistent'||value.account_id===undefined))
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['sms_commands_enabled'],message:'SMS commands require an enabled pinned text adapter'});
  for(const key of ['sms_forward_enabled','alert_push_enabled'] as const){
    if(value[key]===true&&(!value.enabled||value.text_enabled!==true||value.session_mode!=='persistent'||value.account_id===undefined))
      ctx.addIssue({code:z.ZodIssueCode.custom,path:[key],message:'Notifications require an enabled pinned text adapter'});
  }
});
export const configSchema = z.object({
 server: z.object({ host: z.string().min(1), port, public_host: z.string().min(1) }),
 database: z.object({ host: z.string().min(1), port, database: z.string().min(1), user: z.string().min(1), password: z.string().min(1), sslMode: z.enum(['disable','require','verify-full']).optional() }),
 paths: z.object({ assets: z.string().min(1), web: z.string().min(1), run: z.string().min(1) }),
 adapters: z.object({ qq: adapter, telegram }),
 // Deprecated and ignored: runtime logging is disabled (D03/D08). Accepted so existing configs still load.
 log: z.object({ level: z.string() }).partial().optional(),
 test: z.object({ probe_api: z.boolean(), probe_answer_inbound: z.boolean() }),
 // External SIP / SMPP access (docs/20261201). Every listener is off unless enabled.
 access: z.object({
   host: z.string().min(1).default('sip-core.mwm.mom'),
   smpp_enabled: z.boolean().default(false), smpp_port: port.default(47870),
   sip_enabled: z.boolean().default(false), sip_port: port.default(47880),
   rtp_start: port.default(47900), rtp_end: port.default(47939),
   sip_realm: z.string().min(1).optional(),
   ari_port: port.default(47881), ari_user: z.string().min(1).default('sip2im'), ari_password: z.string().min(1).optional(),
   media_port: port.default(47882),
   ami_port: port.default(47883), ami_user: z.string().min(1).default('sip2im'), ami_password: z.string().min(1).optional(),
   asterisk_etc: z.string().min(1).optional(),
   recordings_dir: z.string().min(1).optional(),
 }).strict().optional(),
});
export type Config = z.infer<typeof configSchema>;

const safePaths = new Set([
  'server','server.host','server.port','server.public_host',
  'database','database.host','database.port','database.database','database.user','database.password','database.sslMode',
  'paths','paths.assets','paths.web','paths.run',
  'adapters','adapters.qq','adapters.qq.enabled','adapters.qq.socket','adapters.telegram',
  'adapters.telegram.enabled','adapters.telegram.socket','adapters.telegram.api_id','adapters.telegram.api_hash',
  'adapters.telegram.text_enabled','adapters.telegram.sms_commands_enabled','adapters.telegram.session_mode','adapters.telegram.account_id',
  'adapters.telegram.sms_forward_enabled','adapters.telegram.alert_push_enabled',
  'log','log.level','test','test.probe_api','test.probe_answer_inbound',
  'access','access.host','access.smpp_enabled','access.smpp_port','access.sip_enabled','access.sip_port','access.rtp_start','access.rtp_end',
  'access.sip_realm','access.ari_port','access.ari_user','access.media_port','access.ami_port','access.ami_user','access.asterisk_etc','access.recordings_dir',
]);

/** Access settings with defaults applied (the section itself is optional). */
export function accessConfig(config: Config) {
  const a = config.access ?? configSchema.shape.access.unwrap().parse({});
  return { ...a, sip_realm: a.sip_realm ?? a.host, asterisk_etc: a.asterisk_etc ?? config.paths.run.replace(/\/$/, '') + '/asterisk/etc',
    recordings_dir: a.recordings_dir ?? config.paths.run.replace(/\/$/, '').replace(/\/[^/]+$/, '') + '/recordings' };
}

export class ConfigLoadError extends Error {
  constructor(readonly stage:'read'|'toml'|'schema', readonly fields:readonly string[] = []) {
    super('Core configuration could not be loaded');
    this.name='ConfigLoadError';
  }
}

export async function loadConfig(path: string): Promise<Config> {
  let text: string;
  try { text=await readFile(path,'utf8'); } catch { throw new ConfigLoadError('read'); }
  let input: unknown;
  try { input=parse(text); } catch { throw new ConfigLoadError('toml'); }
  try { input=mergePlatformOverlay(input, await readPlatformOverlay(platformConfigPath(path))); } catch { throw new ConfigLoadError('toml'); }
  const result=configSchema.safeParse(input);
  if (result.success) return result.data;
  const fields=[...new Set(result.error.issues.map(issue=>issue.path.join('.')).filter(path=>safePaths.has(path)))].sort();
  throw new ConfigLoadError('schema',fields);
}
