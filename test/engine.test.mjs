import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerEngine } from '../src/player/engine.js';
import { loadTape } from './helpers.mjs';

const { bytes, ledger } = loadTape();

function feedAll(engine, chunkSize = 64 * 1024) {
  for (let i = 0; i < bytes.length; i += chunkSize) {
    engine.ingest(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
  }
}

test('engine mirrors the ledger after a full feed', () => {
  const engine = new PlayerEngine();
  feedAll(engine);
  engine.end();
  const snap = engine.snapshot();
  assert.equal(snap.totals.wefts, ledger.weftCount);
  assert.equal(snap.totals.trial, ledger.trialLedger.length);
  assert.equal(snap.totals.cloth, ledger.clothLedger.length);
  assert.equal(snap.totals.complete, 26);
  assert.equal(snap.totals.errors, 0);
  const expectedNotes = ledger.segments
    .flatMap((s) => [...s.trial, ...s.official])
    .filter((w) => w.remark?.includes('试织结束')).length;
  assert.equal(snap.totals.flaggedNotes, expectedNotes);
});

test('once ended, further ingest is ignored and state is frozen', () => {
  const engine = new PlayerEngine();
  feedAll(engine);
  engine.end();
  const before = engine.snapshot();

  engine.ingest(bytes);
  engine.ingest(bytes);
  const after = engine.snapshot();

  assert.equal(after.totals.bytes, before.totals.bytes, 'ignored ingest must not grow totals');
  assert.equal(after.totals.wefts, before.totals.wefts);
  assert.equal(after.revision, before.revision, 'revision must not change after end');

  engine.end();
  assert.equal(engine.snapshot().revision, before.revision, 'end() is idempotent');
});

test('stopping mid-stream keeps trial wefts out of the cloth surface', () => {
  // Cut just before the first segment's tail line so no commit is possible.
  const tailSpan = ledger.cutPoints[0].tail[0];
  const engine = new PlayerEngine();
  engine.ingest(bytes.subarray(0, tailSpan.start));
  engine.end();

  const snap = engine.snapshot();
  assert.equal(snap.totals.tailCommits, 0);
  assert.equal(snap.totals.cloth, 0);
  assert.ok(snap.totals.trial > 0);
  assert.ok(snap.current.mode === 'TRIAL');
});

test('snapshot is a copy: mutating it does not advance the engine', () => {
  const engine = new PlayerEngine();
  feedAll(engine);
  engine.end();
  const snap = engine.snapshot();
  const rev = snap.revision;
  snap.totals.wefts = -1;
  snap.log.length = 0;
  const fresh = engine.snapshot();
  assert.equal(fresh.revision, rev);
  assert.equal(fresh.totals.wefts, ledger.weftCount);
});

test('a cut before the next frame leaves no buffered wefts to draw', () => {
  // Simulates the tightest interleaving: bytes are ingested, then the feed is
  // cut and the engine ended inside the same microtask, before any animation
  // frame could drain columns.
  const engine = new PlayerEngine({ trackColumns: true });
  const half = Math.floor(bytes.length / 2);
  engine.ingest(bytes.subarray(0, half));
  const before = engine.snapshot();
  assert.ok(before.pendingColumns > 0, 'expected buffered columns before the drain');

  engine.end();
  const sealed = engine.snapshot();
  const drained = engine.drainColumns();
  assert.equal(drained.length, before.pendingColumns, 'drain must flush exactly what was buffered');
  assert.equal(engine.drainColumns().length, 0, 'draining twice yields nothing');

  const again = engine.snapshot();
  assert.equal(again.revision, sealed.revision, 'revision frozen once end() has settled');
  assert.equal(again.totals.wefts, before.totals.wefts);
});
