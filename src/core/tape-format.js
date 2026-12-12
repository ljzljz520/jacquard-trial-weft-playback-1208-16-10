export const ZONE = Object.freeze({ TRIAL: 'TRIAL', OFFICIAL: 'OFFICIAL' });
export const CLAIM = Object.freeze({ TRIAL: 'TRIAL', CLOTH: 'CLOTH', VOID: 'VOID' });

export const HEADER = 'WRP1';
export const LF = 0x0a;

// Splits one record line into fields. Quoted runs stay intact even when they
// contain spaces, and quote metadata is preserved so structural fields can be
// distinguished from annotation text.
export function splitFields(line) {
  const fields = [];
  let value = '';
  let inQuote = false;
  let escaped = false;
  let quoteClosed = false;
  let started = false;

  const push = () => {
    fields.push({ value, quoted: quoteClosed });
    value = '';
    quoteClosed = false;
    started = false;
  };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inQuote) {
      if (escaped) {
        value += ch === 'n' ? '\n' : ch === 't' ? '\t' : ch;
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inQuote = false;
        quoteClosed = true;
      } else {
        value += ch;
      }
      continue;
    }

    if (ch === ' ') {
      if (started || quoteClosed) push();
      continue;
    }

    if (ch === '"') {
      // A quote may only open a field; `a"b"` is malformed.
      if (started || quoteClosed) return { ok: false, fields: [] };
      inQuote = true;
      started = true;
      continue;
    }

    if (quoteClosed) return { ok: false, fields: [] };
    value += ch;
    started = true;
  }

  if (inQuote || escaped) return { ok: false, fields: [] };
  if (started || quoteClosed) push();
  return { ok: true, fields };
}

export function isWeftNumber(value) {
  return typeof value === 'string' && /^\d{5}$/.test(value);
}

export function isSignature(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
}

export function isCount(value) {
  return typeof value === 'string' && /^\d{1,4}$/.test(value);
}
