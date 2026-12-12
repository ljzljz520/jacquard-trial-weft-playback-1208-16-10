import test from 'node:test';
import assert from 'node:assert/strict';
import { TapeParser } from '../src/core/parser.js';
import { sigHeader, sigTail, sigWeft } from '../src/core/fnv.js';

const enc = new TextEncoder();

function run(lines) {
  const parser = new TapeParser();
  parser.push(enc.encode(lines.join('\n') + '\n'));
  parser.end();
  return parser;
}

function header(segId, trial, official, sig = null) {
  return `WRP1 ${segId} ${trial} ${official} ${sig ?? sigHeader(segId, trial, official)}`;
}
function weft(segId, no, remark = null, sig = null) {
  const s = sig ?? sigWeft(segId, no, remark);
  return remark === null ? `W ${no} ${s}` : `W ${no} ${s} "${remark}"`;
}
function tail(segId, first, count, sig = null) {
  return `E ${first} ${count} ${sig ?? sigTail(segId, first, count)}`;
}

test('forged tail signature is rejected and stays in the trial zone', () => {
  const p = run([header('S1', 2, 2), weft('S1', '00100'), weft('S1', '00101'), tail('S1', '00102', 2, 'deadbeef')]);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 0);
  assert.ok(p.records.some((r) => r.kind === 'error' && r.code === 'TAIL_REJECTED'));
  assert.ok(p.records.filter((r) => r.kind === 'weft').every((r) => r.zone === 'TRIAL'));
});

test('tail with wrong trial count is rejected', () => {
  const p = run([header('S1', 2, 2), weft('S1', '00100'), weft('S1', '00101'), tail('S1', '00102', 3)]);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 0);
});

test('tail whose first official weft is not contiguous is rejected', () => {
  const p = run([header('S1', 2, 2), weft('S1', '00100'), weft('S1', '00101'), tail('S1', '00105', 2)]);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 0);
  assert.ok(p.records.some((r) => r.code === 'TAIL_REJECTED'));
});

test('out-of-sequence trial weft is voided, not counted as trial', () => {
  const p = run([header('S1', 2, 1), weft('S1', '00100'), weft('S1', '00109'), tail('S1', '00110', 2)]);
  const voids = p.records.filter((r) => r.kind === 'weft' && r.claim === 'VOID');
  assert.equal(voids.length, 1);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 0, 'tail cannot commit past a void');
});

test('tampered weft signature is rejected without claiming either zone', () => {
  const p = run([header('S1', 1, 1), weft('S1', '00100', 'x', '00000000')]);
  const errors = p.records.filter((r) => r.kind === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'WEFT_UNSIGNED');
  assert.equal(p.records.filter((r) => r.kind === 'weft').length, 0);
});

test('a remark that is not quoted is rejected as malformed', () => {
  const p = run([header('S1', 1, 1), 'W 00100 ' + sigWeft('S1', '00100', null) + ' unquoted']);
  assert.ok(p.records.some((r) => r.code === 'LINE_INVALID'));
});

test('a bogus header signature invalidates the whole segment', () => {
  const p = run([header('S1', 1, 1, 'deadbeef'), weft('S1', '00100'), tail('S1', '00101', 1)]);
  assert.ok(p.records.some((r) => r.code === 'HEADER_INVALID'));
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 0);
  assert.ok(p.records.filter((r) => r.kind === 'weft').every((r) => r.claim === 'VOID'));
});

test('an oversized line is dropped without breaking the next record', () => {
  const p = run([header('S1', 1, 1), `W ${'0'.repeat(9000)}`, weft('S1', '00100'), tail('S1', '00101', 1)]);
  assert.ok(p.records.some((r) => r.code === 'LINE_TOO_LONG'));
  assert.equal(p.records.filter((r) => r.kind === 'weft' && r.claim === 'TRIAL').length, 1);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 1);
});

test('official weft count cannot exceed the declared total', () => {
  const lines = [header('S1', 1, 2), weft('S1', '00100'), tail('S1', '00101', 1)];
  lines.push(weft('S1', '00101'), weft('S1', '00102'), weft('S1', '00103'));
  const p = run(lines);
  const cloth = p.records.filter((r) => r.kind === 'weft' && r.claim === 'CLOTH');
  assert.equal(cloth.length, 2);
  assert.ok(p.records.some((r) => r.code === 'TOO_MANY_WEFTS'));
});

test('a second tail after commit is rejected', () => {
  const p = run([
    header('S1', 1, 1), weft('S1', '00100'), tail('S1', '00101', 1),
    weft('S1', '00101'), tail('S1', '00102', 1),
  ]);
  assert.equal(p.records.filter((r) => r.kind === 'tail').length, 1);
  assert.ok(p.records.some((r) => r.code === 'TAIL_REJECTED'));
});
