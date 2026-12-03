import{readFile}from'node:fs/promises';
import{resolve}from'node:path';
import{expect,it}from'vitest';
it('adds only the explicit retired_unknown terminal disposition and never mutates rows automatically',async()=>{const sql=await readFile(resolve('migrations/0041_login_retired_unknown.sql'),'utf8');expect(sql).toContain("terminal_outcome IN ('ack','offline','invalid','retired_unknown')");expect(sql).toContain('DROP CONSTRAINT platform_login_terminal_evidence_check');expect(sql).toContain('DROP CONSTRAINT platform_login_recovery_audit_terminal_outcome_check');expect(sql).not.toMatch(/UPDATE\s+platform_login_operation/i);expect(sql).not.toMatch(/DELETE\s+FROM\s+platform_login_operation/i);});
