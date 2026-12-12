import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSampleManifest,
  expectedClothLedger,
  expectedTrialLedger,
} from './sample-data.mjs';
import { sigHeader, sigTail, sigWeft } from '../src/core/fnv.js';
import { quoteRemark } from '../src/core/encoding.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..', 'samples');
mkdirSync(outDir, { recursive: true });

const manifest = buildSampleManifest();
const lines = [];
const meta = { segments: [], cutPoints: [] };
let offset = 0;

function emit(line) {
  const start = offset;
  offset += Buffer.byteLength(line, 'utf8') + 1; // + LF
  lines.push(line);
  return { start, end: offset - 1 };
}

// Byte range of the token at a space-separated field index on a remark-free
// prefix of the line. Safe because every field before a remark is bare ASCII.
function fieldSpan(line, lineSpan, fieldIndex) {
  const parts = line.split(' ');
  let byteCursor = 0;
  for (let i = 0; i < fieldIndex; i++) byteCursor += Buffer.byteLength(parts[i], 'utf8') + 1;
  return {
    start: lineSpan.start + byteCursor,
    end: lineSpan.start + byteCursor + Buffer.byteLength(parts[fieldIndex], 'utf8'),
  };
}

// Byte range of the text between the surrounding quotes of the final field.
function remarkSpan(line, lineSpan) {
  const open = line.indexOf('"');
  const close = line.lastIndexOf('"');
  return {
    start: lineSpan.start + Buffer.byteLength(line.slice(0, open + 1), 'utf8'),
    end: lineSpan.start + Buffer.byteLength(line.slice(0, close), 'utf8'),
  };
}

for (const seg of manifest) {
  emit(
    ['WRP1', seg.segmentId, String(seg.declaredTrial), String(seg.declaredOfficial),
      sigHeader(seg.segmentId, seg.declaredTrial, seg.declaredOfficial)].join(' '),
  );

  const remarkSpans = [];
  for (const w of seg.trial) {
    const fields = ['W', w.weftNo, sigWeft(seg.segmentId, w.weftNo, w.remark)];
    if (w.remark !== null) fields.push(quoteRemark(w.remark));
    const line = fields.join(' ');
    const span = emit(line);
    if (w.remark !== null) remarkSpans.push(remarkSpan(line, span));
  }

  const lastTrial = seg.trial[seg.trial.length - 1].weftNo;
  const firstOfficial = String(Number(lastTrial) + 1).padStart(5, '0');
  if (firstOfficial !== seg.officialFirstWeft) {
    throw new Error(`manifest disagrees on first official weft for ${seg.segmentId}`);
  }
  const tailSpan = emit(
    ['E', seg.officialFirstWeft, String(seg.declaredTrial),
      sigTail(seg.segmentId, seg.officialFirstWeft, seg.declaredTrial)].join(' '),
  );

  let firstOfficialSpan = null;
  for (const w of seg.official) {
    const fields = ['W', w.weftNo, sigWeft(seg.segmentId, w.weftNo, w.remark)];
    if (w.remark !== null) fields.push(quoteRemark(w.remark));
    const line = fields.join(' ');
    const span = emit(line);
    if (w.remark !== null) remarkSpans.push(remarkSpan(line, span));
    if (firstOfficialSpan === null) firstOfficialSpan = fieldSpan(line, span, 1);
  }

  meta.cutPoints.push({
    segmentId: seg.segmentId,
    remark: remarkSpans,
    tail: [tailSpan],
    firstOfficial: [firstOfficialSpan],
  });
  meta.segments.push({
    segmentId: seg.segmentId,
    declaredTrial: seg.declaredTrial,
    declaredOfficial: seg.declaredOfficial,
    officialFirstWeft: seg.officialFirstWeft,
    trial: seg.trial,
    official: seg.official,
  });
}

const tape = `${lines.join('\n')}\n`;
if (Buffer.byteLength(tape, 'utf8') !== offset) {
  throw new Error(`byte accounting drifted: ${Buffer.byteLength(tape, 'utf8')} vs ${offset}`);
}
writeFileSync(resolve(outDir, 'tape.wrp'), tape, 'utf8');

meta.byteLength = offset;
meta.lineCount = lines.length;
meta.weftCount = manifest.reduce((n, s) => n + s.wefts.length, 0);
meta.trialLedger = expectedTrialLedger(manifest);
meta.clothLedger = expectedClothLedger(manifest);
writeFileSync(resolve(outDir, 'ledger.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

console.log(
  `wrote samples/tape.wrp: ${meta.byteLength} bytes, ${meta.lineCount} lines, ` +
    `${meta.weftCount} wefts across ${meta.segments.length} segments, ` +
    `${meta.cutPoints.length} cut-point groups`,
);
