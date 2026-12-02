import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {expect,it} from 'vitest';
import {defaultEmailConfig,emptyEmailHealth,emailReasons} from '../src/email/types.js';

it('seeds exactly the frozen default-off singleton and empty health with three independent UUIDs',async()=>{
  const sql=await readFile(resolve('migrations/0039_email_current_state.sql'),'utf8');
  const seed=sql.slice(sql.indexOf('INSERT INTO email_configuration'),sql.indexOf('CREATE FUNCTION valid_email_uidls'));
  expect(seed.match(/gen_random_uuid\(\)/g)).toHaveLength(3);
  const literals=[...seed.matchAll(/'({[^\n]+})'/g)].map(x=>JSON.parse(x[1]!));
  expect(literals).toEqual([defaultEmailConfig(),{smtpPassword:null,pop3Password:null,commandKey:null},emptyEmailHealth()]);
  expect(sql).toContain('CHECK (id IS TRUE)');expect(sql).toContain('INSERT INTO email_mailbox_state(id,epoch) SELECT true,epoch');
  for(const reason of emailReasons)expect(sql).toContain("'"+reason+"'");
});
it('only introduces two bounded current-state tables and original SMS fields, never mail/history ledgers or backfill',async()=>{
  const sql=await readFile(resolve('migrations/0039_email_current_state.sql'),'utf8');
  expect([...sql.matchAll(/CREATE TABLE (\w+)/g)].map(x=>x[1])).toEqual(['email_configuration','email_mailbox_state']);
  expect(sql).not.toMatch(/(?:INSERT INTO|UPDATE) sms_message|(?:INSERT INTO|UPDATE) sms_task|CREATE TABLE[^;]*(?:archive|ledger|receipt)/i);
  for(const fn of ['valid_email_config(config)','valid_email_secrets(secrets)','valid_email_health(health)','valid_email_uidls(seen_uidls)','valid_email_forward_result(email_forward_result)'])expect(sql).toContain(fn);
  expect(sql).toContain('IS TRUE');expect(sql).toContain('n>2048');expect(sql).toContain('count(DISTINCT value)=n');
  expect(sql).toContain("origin='email' AND valid_email_intent(email_scope)");expect(sql).toContain('sms_task_email_request');
  expect(sql).toContain("origin<>'email' AND email_scope IS NULL AND email_request_id IS NULL AND payload_hash IS NULL");
});
it('captures only newly inserted alert episodes and leaves pre-existing or conflict-update alerts alone',async()=>{
  const sql=await readFile(resolve('migrations/0040_email_alert_current.sql'),'utf8');
  expect(sql).not.toMatch(/CREATE TABLE|BEFORE INSERT|AFTER UPDATE|INSERT INTO alert/i);
  expect(sql).toContain('AFTER INSERT ON alert FOR EACH ROW');expect(sql).toContain("NEW.state<>'open'");
  expect(sql).toContain("c.config->'alertsEnabled'<>'true'::jsonb");expect(sql).toContain("minSeverity'='critical'");
  expect(sql).toContain("'scope',jsonb_build_object('installationId',c.installation_id,'epoch',c.epoch,'revision',c.revision)");
  expect(sql).toContain('WHERE id=NEW.id');expect(sql).not.toContain('NEW.detail');expect(sql).not.toContain('FOR SHARE');
});
