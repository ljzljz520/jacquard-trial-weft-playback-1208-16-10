import { TapeParser } from '../core/parser.js';

// Browser-side throughput worker. It fetches the sample tape, replicates it to
// the requested size, and parses a disjoint line-aligned slice with the same
// parser the player uses, so four workers measure four real cores.

self.onmessage = async (event) => {
  const { start, end, targetBytes, url } = event.data;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    const source = new Uint8Array(await res.arrayBuffer());
    const reps = Math.ceil(targetBytes / source.length);
    const stream = new Uint8Array(source.length * reps);
    for (let i = 0; i < reps; i++) stream.set(source, i * source.length);

    // Snap the slice outward to whole segments so each worker owns complete
    // header/weft/tail runs and never sees a half segment.
    let from = Math.min(start, stream.length);
    let to = Math.min(end, stream.length);
    while (from > 0 && !atSegmentStart(stream, from)) from -= 1;
    if (to < stream.length && !atSegmentStart(stream, to)) {
      while (to < stream.length && !atSegmentStart(stream, to)) to += 1;
    }

    const t0 = performance.now();
    const parser = new TapeParser({ retainRecords: false });
    const CHUNK = 1 << 18;
    for (let i = from; i < to; i += CHUNK) {
      parser.push(stream.subarray(i, Math.min(i + CHUNK, to)));
    }
    parser.end();
    const ms = performance.now() - t0;

    self.postMessage({ bytes: to - from, wefts: parser.weftCount, errors: parser.errorCount, ms });
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};

function atSegmentStart(bytes, i) {
  if (i === 0) return true;
  if (bytes[i - 1] !== 0x0a) return false;
  return bytes[i] === 0x57 && bytes[i + 1] === 0x52 && bytes[i + 2] === 0x50 && bytes[i + 3] === 0x31 && bytes[i + 4] === 0x20;
}
