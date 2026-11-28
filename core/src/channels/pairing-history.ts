import type pg from 'pg';
import {validPgTimestamp} from '../util/cursor.js';

type Platform = 'qq' | 'telegram';
export type PairingHistoryItem = {
  id: string; platform: Platform; displayName: string | null; pairedAt: number;
  revokedAt: number | null; revokeReason: string | null;
};
export type PairingHistoryPage = {data: PairingHistoryItem[]; nextCursor: string | null};
type HistoryRow = PairingHistoryItem & {cursorTime: string};

export class BadPairingHistoryCursor extends Error {}
function readCursor(encoded: string, platform: Platform) {
  let decoded: unknown;
  try {
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(encoded)) throw new Error('encoding');
    decoded = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
  } catch { throw new BadPairingHistoryCursor('BAD_CURSOR'); }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new BadPairingHistoryCursor('BAD_CURSOR');
  const {platform:scope,time,id}=decoded as Record<string,unknown>;
  if (scope!==platform || !validPgTimestamp(time) || typeof id!=='string' || !/^[-_a-zA-Z0-9]{1,128}$/.test(id)) {
    throw new BadPairingHistoryCursor('BAD_CURSOR');
  }
  return {time,id};
}

/** A history projection only. It does not issue, redeem, renew or revoke a pairing. */
export async function listPairingHistory(pool: pg.Pool, platform: Platform, limit: number, encoded?: string): Promise<PairingHistoryPage> {
  const cursor = encoded === undefined ? null : readCursor(encoded,platform);
  const {rows} = await pool.query<HistoryRow>(`SELECT id,platform,display_name AS "displayName",
       floor(extract(epoch from paired_at)*1000)::double precision AS "pairedAt",
       floor(extract(epoch from revoked_at)*1000)::double precision AS "revokedAt",
       revoke_reason AS "revokeReason", paired_at::text AS "cursorTime"
    FROM paired_user WHERE platform=$1
      AND ($2::timestamptz IS NULL OR (paired_at,id)<($2::timestamptz,$3::text))
    ORDER BY paired_at DESC,id DESC LIMIT $4`, [platform,cursor?.time??null,cursor?.id??null,limit+1]);
  const page=rows.slice(0,limit),last=page.at(-1);
  return {
    data:page.map(({id,platform,displayName,pairedAt,revokedAt,revokeReason})=>({id,platform,displayName,pairedAt,revokedAt,revokeReason})),
    nextCursor:last&&rows.length>limit?Buffer.from(JSON.stringify({platform,time:last.cursorTime,id:last.id})).toString('base64url'):null,
  };
}
