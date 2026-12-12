import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TapeParser, claimsByWeft } from '../src/core/parser.js';

export function loadTape() {
  const bytes = new Uint8Array(readFileSync(resolve('samples/tape.wrp')));
  const ledger = JSON.parse(readFileSync(resolve('samples/ledger.json'), 'utf8'));
  return { bytes, ledger };
}

export function parseWhole(bytes) {
  const parser = new TapeParser();
  parser.push(bytes);
  parser.end();
  return parser;
}

export function parseBytewise(bytes) {
  const parser = new TapeParser();
  const one = new Uint8Array(1);
  for (let i = 0; i < bytes.length; i++) {
    one[0] = bytes[i];
    parser.push(one);
  }
  parser.end();
  return parser;
}

export function parseSplitAt(bytes, cut) {
  const parser = new TapeParser();
  parser.push(bytes.subarray(0, cut));
  parser.push(bytes.subarray(cut));
  parser.end();
  return parser;
}

// Collapses parser output to the exact identity tuple that the finished-cloth
// ledger is keyed on. Remark text is intentionally not part of identity.
export function identitySequence(parser) {
  return claimsByWeft(parser).map((r) => `${r.segmentId}|${r.weftNo}|${r.zone}|${r.claim}`);
}

export function summary(parser) {
  const closes = parser.records.filter((r) => r.kind === 'segment-close');
  return {
    wefts: parser.weftCount,
    errors: parser.errorCount,
    truncatedBytes: parser.truncatedBytes,
    segments: closes.length,
    complete: closes.filter((c) => c.complete).length,
    commits: parser.records.filter((r) => r.kind === 'tail').length,
    claims: claimsByWeft(parser),
    records: parser.records,
  };
}

export function expectedLedger(ledger) {
  return JSON.parse(readFileSync(resolve('samples/ledger.json'), 'utf8'));
}
