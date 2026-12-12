import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadTape,
  parseWhole,
  parseBytewise,
  parseSplitAt,
  identitySequence,
  summary,
} from './helpers.mjs';

const { bytes, ledger } = loadTape();
const baseline = identitySequence(parseWhole(bytes));

function assertSameAsBaseline(parser, at) {
  assert.deepEqual(identitySequence(parser), baseline, `identity drifted when split at byte ${at}`);
  const s = summary(parser);
  assert.equal(s.errors, 0, `unexpected rejection at byte ${at}: ${firstError(parser)}`);
  assert.equal(s.wefts, ledger.weftCount);
  assert.equal(s.complete, ledger.segments.length);
}

function firstError(parser) {
  const e = parser.records.find((r) => r.kind === 'error');
  return e ? `${e.code} ${e.message}` : 'none';
}

test('baseline: whole-tape read yields the full ledger', () => {
  assert.equal(baseline.length, ledger.weftCount);
  const s = summary(parseWhole(bytes));
  assert.equal(s.errors, 0);
});

test('byte-at-a-time streaming matches the whole-tape ledger', () => {
  assertSameAsBaseline(parseBytewise(bytes), 'bytewise');
});

// Cutting inside a quoted remark, the tail record, and the first official weft
// number covers the three boundaries the state machine must respect. Every
// byte inside each span is exercised, not just the boundaries themselves.
test('cutting at any byte inside remarks / tail / first official weft is lossless', () => {
  let cuts = 0;
  for (const group of ledger.cutPoints) {
    for (const span of [...group.remark, ...group.tail, ...group.firstOfficial]) {
      for (let at = span.start; at <= span.end; at++) {
        assertSameAsBaseline(parseSplitAt(bytes, at), at);
        cuts += 1;
      }
    }
  }
  assert.ok(cuts > 500, `expected a dense set of cut points, exercised ${cuts}`);
});

test('cutting at every byte of the whole tape is lossless', () => {
  for (let at = 0; at <= bytes.length; at++) {
    const s = summary(parseSplitAt(bytes, at));
    assert.equal(s.errors, 0, `split at ${at} raised ${firstError(parseSplitAt(bytes, at))}`);
    assert.deepEqual(identitySequence(parseSplitAt(bytes, at)), baseline, `identity drifted at ${at}`);
  }
});
