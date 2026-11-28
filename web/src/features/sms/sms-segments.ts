// GSM 03.38 default alphabet and extension table (each extension takes two septets).
const gsmBasic = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
const gsmExtended = new Set('\f^{}\\[~]|€');

/** A preview for standard headers. Actual segmentation is decided by Android's SmsManager. */
export function estimateSmsSegments(body: string): { characters: number; segments: number } {
  let characters = 0;
  let gsm = true;
  let septets = 0;
  for (const symbol of body) {
    characters++;
    if (!gsm) continue;
    if (gsmBasic.has(symbol)) septets++;
    else if (gsmExtended.has(symbol)) septets += 2;
    else gsm = false;
  }
  const total = gsm ? septets : body.length;
  if (total <= (gsm ? 160 : 70)) return { characters, segments: total === 0 ? 0 : 1 };

  // Do not split an extension escape pair or a Unicode surrogate pair across parts.
  const capacity = gsm ? 153 : 67;
  let segments = 1;
  let used = 0;
  for (const symbol of body) {
    const width = gsm ? (gsmExtended.has(symbol) ? 2 : 1) : symbol.length;
    if (used + width > capacity) {
      segments++;
      used = 0;
    }
    used += width;
  }
  return { characters, segments };
}
