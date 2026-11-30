/** Parsed v1 inbound SMS envelopes and the normalisation applied before storage (D08: no quarantine). */
const eventFields = ['v', 'type', 'id', 'ts', 'payload'] as const;
const payloadFields = ['subId', 'slot', 'from', 'fromKind', 'body', 'receivedAt', 'parts'] as const;
const observedPayloadFields = [...payloadFields, 'broadcast'] as const;
const broadcastFields = ['source', 'observedAt', 'pduFormat'] as const;
const eventIdPattern = /^evt_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export function isSmsEventId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 30 && eventIdPattern.test(value);
}

function exactDataFields(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== fields.length) return false;
  return fields.every(field => {
    const property = Object.getOwnPropertyDescriptor(value, field);
    return property?.enumerable === true && 'value' in property;
  });
}

const integer = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const timestamp = (value: unknown): value is number => integer(value) && value >= 0 && value <= 8_640_000_000_000_000;

type SmsBroadcastObservation = {
  source: 'android_sms_received'; observedAt: number | null; pduFormat: '3gpp' | '3gpp2' | null;
};

/** Protocol-parsed v1 event, not original JSON wire bytes or Android PDU data. */
export type ParsedSmsEnvelope = {
 v: 1; type: 'sms.received'; id: string; ts: number;
 payload: {subId:number|null; slot:number|null; from:string; fromKind:'e164'|'short'|'unknown'; body:string; receivedAt:number; parts:number; broadcast?:SmsBroadcastObservation};
};

/** Validate the complete v1 parsed shape without reparsing and stripping fields. */
export function isParsedSmsEnvelope(input: unknown): input is ParsedSmsEnvelope {
  if (!exactDataFields(input, eventFields)) return false;
  const p = input.payload;
  if (!exactDataFields(p, payloadFields)) {
    if (!exactDataFields(p, observedPayloadFields) || !exactDataFields(p.broadcast, broadcastFields)) return false;
    const {source, observedAt, pduFormat} = p.broadcast;
    if (source !== 'android_sms_received' || (observedAt !== null && !timestamp(observedAt)) ||
        (pduFormat !== '3gpp' && pduFormat !== '3gpp2' && pduFormat !== null)) return false;
  }
  return input.v === 1 && input.type === 'sms.received' && isSmsEventId(input.id) && timestamp(input.ts) &&
    (p.subId === null || integer(p.subId)) && (p.slot === null || (integer(p.slot) && p.slot >= 0)) &&
    typeof p.from === 'string' && (p.fromKind === 'e164' || p.fromKind === 'short' || p.fromKind === 'unknown') &&
    typeof p.body === 'string' && timestamp(p.receivedAt) && integer(p.parts) && p.parts > 0;
}


export function hasPostgresInvalidString(value: unknown): boolean {
  if (typeof value === 'string') {
    for (let i=0; i<value.length; i++) {
      const c=value.charCodeAt(i);
      if (c===0) return true;
      if (c>=0xd800 && c<=0xdbff) {
        const next=value.charCodeAt(++i);
        if (!(next>=0xdc00 && next<=0xdfff)) return true;
      } else if (c>=0xdc00 && c<=0xdfff) return true;
    }
    return false;
  }
  if (Array.isArray(value)) return value.some(hasPostgresInvalidString);
  if (value && typeof value === 'object') return Object.entries(value).some(([k,v])=>hasPostgresInvalidString(k)||hasPostgresInvalidString(v));
  return false;
}

/** Replace NUL and unpaired surrogates, which PostgreSQL text and jsonb cannot store, with U+FFFD. */
export function storableText(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 0) { out += '\uFFFD'; continue; }
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { out += value[i]! + value[i + 1]!; i++; } else out += '\uFFFD';
      continue;
    }
    out += c >= 0xdc00 && c <= 0xdfff ? '\uFFFD' : value[i]!;
  }
  return out;
}

export const MAX_STORED_PARTS = 255;
export const MAX_STORED_PEER = 256;

/** Every parsed envelope becomes a storable one; nothing is held back for custody. */
export function storableSmsEnvelope(event: ParsedSmsEnvelope): ParsedSmsEnvelope {
  const p = event.payload;
  return { ...event, payload: { ...p,
    from: storableText(p.from).slice(0, MAX_STORED_PEER),
    body: storableText(p.body),
    parts: Math.min(Math.max(p.parts, 1), MAX_STORED_PARTS),
  } };
}
