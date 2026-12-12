import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeStream,
  runFourReader,
  loadSourceTape,
  segmentStarts,
  parseSlice,
} from '../scripts/throughput.mjs';

const TARGET_MIB_PER_SEC = 6;
const SOURCE = loadSourceTape();

test('four readers cover a 24 MiB stream with no slipped bytes', async () => {
  const stream = makeStream(SOURCE, 24 * 1024 * 1024);
  const starts = segmentStarts(stream);
  const totalSegments = starts.length - 1;
  const per = Math.ceil(totalSegments / 4);

  // Sequential reference over the same aligned slices, so the parallel run is
  // checked against exact per-slice counts rather than a rounded total.
  let expectedWefts = 0;
  let expectedErrors = 0;
  for (let w = 0; w < 4; w++) {
    const first = w * per;
    const last = Math.min(first + per, totalSegments);
    if (first >= last) continue;
    const r = parseSlice(stream, starts[first], starts[last]);
    expectedWefts += r.wefts;
    expectedErrors += r.errors;
  }

  const result = await runFourReader(stream, 4);
  assert.equal(result.workers, 4);
  assert.equal(result.errors, 0);
  assert.equal(result.totalWefts, expectedWefts);
  assert.equal(result.totalBytes, stream.length);
  assert.equal(expectedErrors, 0);
  // 318 wefts * an exact whole number of 26-segment replicas.
  assert.equal(result.totalWefts % 318, 0);
});

test('four-core read sustains at least 6 MiB/s', async () => {
  // Warm up so the measurement is not dominated by JIT and page faults.
  await runFourReader(makeStream(SOURCE, 6 * 1024 * 1024), 4);
  const stream = makeStream(SOURCE, 48 * 1024 * 1024);
  const result = await runFourReader(stream, 4);
  assert.equal(result.errors, 0);
  assert.ok(
    result.mibPerSecond >= TARGET_MIB_PER_SEC,
    `throughput ${result.mibPerSecond.toFixed(2)} MiB/s below ${TARGET_MIB_PER_SEC} MiB/s`,
  );
});
