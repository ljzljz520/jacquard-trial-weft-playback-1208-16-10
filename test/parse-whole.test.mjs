import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTape, parseWhole, summary } from './helpers.mjs';

test('whole-tape parse matches the finished-cloth ledger exactly', () => {
  const { bytes, ledger } = loadTape();
  const parser = parseWhole(bytes);
  const s = summary(parser);

  assert.equal(s.errors, 0, 'no rejected records on a clean tape');
  assert.equal(s.wefts, ledger.weftCount);
  assert.equal(s.segments, 26);
  assert.equal(s.complete, 26);
  assert.equal(s.commits, 26, 'one real tail per segment');

  const ordered = [];
  for (const seg of ledger.segments) {
    for (const w of [...seg.trial, ...seg.official]) {
      ordered.push(`${seg.segmentId}|${w.weftNo}|${w.zone}|${w.claim}`);
    }
  }
  const got = s.claims.map((r) => `${r.segmentId}|${r.weftNo}|${r.zone}|${r.claim}`);
  assert.deepEqual(got, ordered);
});

test('every cloth weft on the finished surface is claimed CLOTH', () => {
  const { bytes, ledger } = loadTape();
  const s = summary(parseWhole(bytes));
  const cloth = s.claims.filter((r) => r.zone === 'OFFICIAL');
  assert.equal(cloth.length, ledger.clothLedger.length);
  for (const r of cloth) assert.equal(r.claim, 'CLOTH');
});

test('every trial weft stays in the trial zone', () => {
  const { bytes, ledger } = loadTape();
  const s = summary(parseWhole(bytes));
  const trial = s.claims.filter((r) => r.zone === 'TRIAL');
  assert.equal(trial.length, ledger.trialLedger.length);
  for (const r of trial) assert.equal(r.claim, 'TRIAL');
});
