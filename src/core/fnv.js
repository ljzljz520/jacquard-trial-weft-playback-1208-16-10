const ENCODER = new TextEncoder();

// FNV-1a 32-bit. Integrity check for tape fields, not a security primitive.
export function fnv1a32(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function fnvHex(text) {
  return fnv1a32(ENCODER.encode(text)).toString(16).padStart(8, '0');
}

export function sigHeader(segmentId, trialCount, officialCount) {
  return fnvHex(`H|${segmentId}|${trialCount}|${officialCount}`);
}

export function sigWeft(segmentId, weftNo, remark) {
  // The NUL sentinel keeps "no remark" distinct from an empty remark.
  return fnvHex(`W|${segmentId}|${weftNo}|${remark === null ? '\u0000' : `R${remark}`}`);
}

export function sigTail(segmentId, firstOfficialWeft, trialCount) {
  return fnvHex(`E|${segmentId}|${firstOfficialWeft}|${trialCount}`);
}
