import {createHash}from'node:crypto';
import type pg from'pg';
/** Email control reads cannot borrow an expiry sampled before a pool/SQL wait. */
export async function authenticateEmailSession(pool:Pick<pg.Pool,'query'>,token:string,now:()=>number=Date.now):Promise<string|null>{
 if(typeof token!=='string'||token.length<1||token.length>4096)return null;
 const result=await pool.query<{adminId:string;expiresAt:Date}>(
  'SELECT admin_id AS "adminId",expires_at AS "expiresAt" FROM admin_session WHERE token_hash=$1 AND expires_at>clock_timestamp()',
  [createHash('sha256').update(token).digest()]);
 const row=result.rowCount===1?result.rows[0]:undefined;
 const expires=row?.expiresAt instanceof Date?row.expiresAt.getTime():NaN;
 // This is deliberately after the await. No asynchronous operation separates it from returning authority.
 const at=now();
 return row&&typeof row.adminId==='string'&&row.adminId.length>0&&Number.isSafeInteger(expires)&&Number.isSafeInteger(at)&&expires>at?row.adminId:null;
}
