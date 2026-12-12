import { makeStream, runFourReader, loadSourceTape } from './throughput.mjs';

const MIB = 1024 * 1024;
const targetMib = Number(process.argv[2] || 48);

const source = loadSourceTape();
const stream = makeStream(source, targetMib * MIB);
const result = await runFourReader(stream, 4);

console.log(`source tape      ${source.length} bytes`);
console.log(`stream           ${(stream.length / MIB).toFixed(2)} MiB`);
console.log(`workers          ${result.workers}`);
console.log(`wefts parsed     ${result.totalWefts}`);
console.log(`rejections       ${result.errors}`);
console.log(`elapsed          ${(result.elapsedMs / 1000).toFixed(3)} s`);
console.log(`throughput       ${result.mibPerSecond.toFixed(1)} MiB/s (target 6 MiB/s)`);

if (result.errors !== 0) {
  console.error('FAIL: readers reported rejections');
  process.exit(1);
}
if (result.totalBytes !== stream.length) {
  console.error('FAIL: readers did not cover the whole stream');
  process.exit(1);
}
if (result.mibPerSecond < 6) {
  console.error('FAIL: throughput below 6 MiB/s');
  process.exit(1);
}
console.log('OK');
