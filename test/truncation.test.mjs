import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTape, parseWhole, summary } from './helpers.mjs';
import { TapeParser } from '../src/core/parser.js';
import { sigWeft, sigTail } from '../src/core/fnv.js';

const { bytes, ledger } = loadTape();
const base = summary(parseWhole(bytes));

function ledgerCloth() {
  const rows = [];
  for (const seg of ledger.segments) {
    for (const w of seg.official) rows.push(`${seg.segmentId}|${w.weftNo}|CLOTH`);
  }
  return rows;
}

function clothClaims(parser) {
  return summary(parser).claims
    .filter((c) => c.zone === 'OFFICIAL' && c.claim === 'CLOTH')
    .map((c) => `${c.segmentId}|${c.weftNo}|CLOTH`);
}

test('a tail line cut before its line feed never commits', () => {
  for (const group of ledger.cutPoints) {
    const tail = group.tail[0];
    const cutAt = tail.start + Math.floor((tail.end - tail.start) / 2);
    const parser = new TapeParser();
    parser.push(bytes.subarray(0, cutAt));
    parser.end();

    const committedForSegment = parser.records.filter(
      (r) => r.kind === 'tail' && r.segmentId === group.segmentId,
    );
    assert.equal(committedForSegment.length, 0, `partial tail committed in ${group.segmentId}`);

    const promoted = summary(parser).claims.filter(
      (c) => c.segmentId === group.segmentId && c.zone === 'OFFICIAL',
    );
    assert.equal(promoted.length, 0, `partial tail promoted a weft in ${group.segmentId}`);
  }
});

test('a remark saying 试织结束 does not by itself move any weft to cloth', () => {
  // Strip every structurally valid tail line out of the tape but keep all
  // wefts, including those whose remark text is 试织结束.
  const text = Buffer.from(bytes).toString('utf8');
  const withoutTails = text
    .split('\n')
    .filter((line) => !line.startsWith('E '))
    .join('\n');
  const parser = new TapeParser();
  parser.push(new TextEncoder().encode(withoutTails));
  parser.end();

  const s = summary(parser);
  assert.equal(s.commits, 0, 'no tail record should exist');
  assert.ok(s.claims.every((c) => c.zone === 'TRIAL'), 'all wefts remain trial');
  assert.ok(s.claims.every((c) => c.claim !== 'CLOTH'), 'no weft may claim cloth');
  assert.equal(clothClaims(parser).length, 0);
});

test('a remark with identical bytes to a tail line is still just a remark', () => {
  // Build a weft line whose quoted remark is literally "E <first> <count> <sig>".
  const parser = new TapeParser();
  const enc = new TextEncoder();
  const first = ledger.segments[0];
  const segId = first.segmentId;
  const tail = `E ${first.officialFirstWeft} ${first.declaredTrial} ${sigTail(segId, first.officialFirstWeft, first.declaredTrial)}`;
  const remarkLine = `W ${first.trial[0].weftNo} ${sigWeft(segId, first.trial[0].weftNo, tail)} "${tail}"\n`;
  parser.push(enc.encode(remarkLine));
  parser.end();

  const s = summary(parser);
  assert.equal(s.commits, 0, 'embedded tail text must not create a tail record');
  assert.ok(s.claims.every((c) => c.zone === 'TRIAL'));
});

test('complete tape still commits every tail (sanity)', () => {
  assert.equal(base.commits, 26);
  assert.deepEqual(clothClaims(parseWhole(bytes)), ledgerCloth());
});
