import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TapeParser } from '../src/core/parser.js';

// Four independent readers over disjoint slices of one byte stream. Slices are
// aligned to segment starts (a WRP1 header line) so each reader parses
// self-contained segments; the aggregate rate is what the 6 MiB/s four-core
// target is measured against.
export function makeStream(bytes, targetBytes) {
  if (bytes.length === 0) throw new Error('source tape is empty');
  const reps = Math.ceil(targetBytes / bytes.length);
  const big = new Uint8Array(bytes.length * reps);
  for (let i = 0; i < reps; i++) big.set(bytes, i * bytes.length);
  return big;
}

// Byte offsets that begin a segment header line.
export function segmentStarts(bytes) {
  const starts = [0];
  const needle = [0x57, 0x52, 0x50, 0x31, 0x20]; // "WRP1 "
  for (let i = 0; i + needle.length <= bytes.length; i++) {
    if (i !== 0 && bytes[i - 1] !== 0x0a) continue;
    let match = true;
    for (let k = 0; k < needle.length; k++) {
      if (bytes[i + k] !== needle[k]) {
        match = false;
        break;
      }
    }
    if (match && i !== 0) starts.push(i);
  }
  if (starts[starts.length - 1] !== bytes.length) starts.push(bytes.length);
  return starts;
}

export function parseSlice(bytes, start, end) {
  const parser = new TapeParser({ retainRecords: false });
  const CHUNK = 1 << 18;
  for (let i = start; i < end; i += CHUNK) {
    parser.push(bytes.subarray(i, Math.min(i + CHUNK, end)));
  }
  parser.end();
  return { wefts: parser.weftCount, errors: parser.errorCount };
}

function workerMain() {
  const { bytes, start, end } = workerData;
  const t0 = performance.now();
  const result = parseSlice(bytes, start, end);
  parentPort.postMessage({ ...result, ms: performance.now() - t0, bytes: end - start });
}

export function runFourReader(bytes, workers = 4) {
  if (!isMainThread) throw new Error('runFourReader must run on the main thread');
  const starts = segmentStarts(bytes);
  const totalSegments = starts.length - 1;
  const per = Math.ceil(totalSegments / workers);
  const jobs = [];
  for (let w = 0; w < workers; w++) {
    const firstSeg = w * per;
    const lastSeg = Math.min(firstSeg + per, totalSegments);
    if (firstSeg >= lastSeg) continue;
    jobs.push({ start: starts[firstSeg], end: starts[lastSeg] });
  }

  const script = fileURLToPath(import.meta.url);
  const t0 = performance.now();
  return Promise.all(
    jobs.map(
      (job) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(script, { workerData: { bytes, ...job } });
          worker.once('message', (msg) => {
            resolve(msg);
            worker.terminate();
          });
          worker.once('error', reject);
        }),
    ),
  ).then((parts) => {
    const elapsedMs = performance.now() - t0;
    const totalBytes = parts.reduce((n, p) => n + p.bytes, 0);
    const totalWefts = parts.reduce((n, p) => n + p.wefts, 0);
    const errors = parts.reduce((n, p) => n + p.errors, 0);
    return {
      workers: parts.length,
      totalBytes,
      totalWefts,
      errors,
      elapsedMs,
      mibPerSecond: totalBytes / 1048576 / (elapsedMs / 1000),
    };
  });
}

if (!isMainThread && workerData && workerData.bytes) {
  workerMain();
}

export function loadSourceTape() {
  return new Uint8Array(readFileSync('samples/tape.wrp'));
}
