export const MAX_PROBE_CLOCK_SKEW_MS = 5_000;
export const validTimestamp = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;

// Compare original device times, not the clipped projection: cached probes never
// become new evidence when the server clock subsequently catches up. Legacy
// future-at-receipt rows (including a poisoned raw key) remain repairable.
const originalTime = `(CASE WHEN jsonb_typeof(device_status.value->'probedAt')='number'
 THEN (device_status.value->>'probedAt')::numeric
 ELSE extract(epoch FROM device_status.observed_at)*1000 END)`;
export const probeStatusSql = `INSERT INTO device_status(device_id,field,value,observed_at,ttl_sec,received_at)
 SELECT $1,$2,$3,LEAST($4::timestamptz,e.received_at),604800,e.received_at
 FROM device_event e WHERE e.id=$6 AND e.device_id=$1 AND e.type='status.snapshot'
 AND $4::timestamptz >= 'epoch'::timestamptz AND $4::timestamptz <= $5::timestamptz
 AND $5::timestamptz <= LEAST(e.received_at,$7::timestamptz)+interval '5 minutes'
 AND ($4::timestamptz <= LEAST(e.received_at,$7::timestamptz)
      OR $5::timestamptz <= LEAST(e.received_at,$7::timestamptz)+$8::double precision*interval '1 millisecond')
 ON CONFLICT(device_id,field) DO UPDATE SET value=excluded.value,observed_at=excluded.observed_at,
 ttl_sec=excluded.ttl_sec,received_at=excluded.received_at
 WHERE device_status.observed_at>device_status.received_at
 OR ${originalTime}>extract(epoch FROM device_status.received_at)*1000+$8::numeric
 OR ${originalTime}<0
 OR (${originalTime}<($3::jsonb->>'probedAt')::numeric AND device_status.observed_at<=excluded.observed_at)`;

// Permissions use raw snapshot ordering independently of the wider legacy SIM
// window, so a large-future legacy snapshot cannot poison a later denial.
// Keep permission arrays unchanged for the existing health reader.
export const permissionsStatusSql = `INSERT INTO device_status(device_id,field,value,observed_at,ttl_sec,received_at)
 SELECT $1,'permissions',$2,LEAST($3::timestamptz,e.received_at),86400,e.received_at
 FROM device_event e WHERE e.id=$4 AND e.device_id=$1 AND e.type='status.snapshot'
 AND $3::timestamptz >= LEAST(e.received_at,$5::timestamptz)-interval '2 hours'
 AND $3::timestamptz <= LEAST(e.received_at,$5::timestamptz)+$6::double precision*interval '1 millisecond'
 AND NOT EXISTS (SELECT 1 FROM device_event prior WHERE prior.device_id=e.device_id
  AND prior.type='status.snapshot' AND prior.id<>e.id AND prior.device_ts>=e.device_ts
  AND prior.device_ts>=prior.received_at-interval '2 hours'
  AND prior.device_ts<=prior.received_at+$6::double precision*interval '1 millisecond')
 ON CONFLICT(device_id,field) DO UPDATE SET value=excluded.value,observed_at=excluded.observed_at,
 ttl_sec=excluded.ttl_sec,received_at=excluded.received_at
 WHERE device_status.observed_at<=excluded.observed_at OR device_status.observed_at>device_status.received_at`;

export function probeStatusParameters(deviceId: string, field: string, value: {probedAt: number},
 snapshotAt: number, eventId: string, ingressAt: number): unknown[] | null {
 if (!validTimestamp(value.probedAt) || value.probedAt === 0) return null;
 return [deviceId,'probe.'+field,JSON.stringify(value),new Date(value.probedAt),new Date(snapshotAt),
  eventId,new Date(ingressAt),MAX_PROBE_CLOCK_SKEW_MS];
}
