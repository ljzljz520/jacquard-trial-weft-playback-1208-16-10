import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const URL = process.env.PLAYER_URL || 'http://127.0.0.1:4173/';
const sha = (buf) => createHash('sha1').update(buf).digest('hex');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  ok  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function waitServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(URL);
      if (res.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error('server did not come up');
}

const server = spawn(process.execPath, ['scripts/serve.mjs'], { stdio: 'ignore' });
let browser;

try {
  await waitServer();
  browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });

  console.log('load');
  await page.goto(URL, { waitUntil: 'networkidle' });
  check('page loads with no JS errors', pageErrors.length === 0, pageErrors.join('; '));
  check('exposes test hook', (await page.evaluate(() => typeof window.__player)) === 'object');

  console.log('instant playback');
  await page.click('#btn-sample');
  await page.waitForFunction(() => window.__player.source?.length > 0);
  await page.selectOption('#rate-select', 'instant');
  await page.click('#btn-start');
  await page.waitForFunction(() => window.__player.engine.ended, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  const full = await page.evaluate(() => {
    const s = window.__player.engine.snapshot();
    return {
      wefts: s.totals.wefts,
      trial: s.totals.trial,
      cloth: s.totals.cloth,
      complete: s.totals.complete,
      errors: s.totals.errors,
      flagged: s.totals.flaggedNotes,
      trialShown: window.__player.trialView.displayed,
      clothShown: window.__player.clothView.displayed,
      fsm: document.getElementById('fsm-state').textContent,
    };
  });
  check('all 318 wefts parsed', full.wefts === 318, `${full.wefts}`);
  check('trial wefts = 145', full.trial === 145, `${full.trial}`);
  check('cloth wefts = 173', full.cloth === 173, `${full.cloth}`);
  check('all 26 segments sealed', full.complete === 26, `${full.complete}`);
  check('no rejected records', full.errors === 0, `${full.errors}`);
  check('92 remark flags recorded', full.flagged === 92, `${full.flagged}`);
  check('every weft rendered in a lane', full.trialShown + full.clothShown === 318,
    `${full.trialShown}+${full.clothShown}`);
  check('both lanes rendered', full.trialShown === 145 && full.clothShown === 173,
    `${full.trialShown}/${full.clothShown}`);
  check('final state machine is sealed', full.fsm.includes('封卷'), full.fsm);

  console.log('cut freezes the picture');
  await page.evaluate(() => window.__player.reset(true));
  await page.click('#btn-sample');
  await page.waitForFunction(() => window.__player.source?.length > 0);
  await page.selectOption('#rate-select', 'demo');
  await page.click('#btn-start');
  await page.waitForFunction(() => window.__player.engine.totals.wefts >= 20, null, { timeout: 15000 });
  await page.click('#btn-cut');
  await page.mouse.move(4, 4);
  const stateAtCut = await page.evaluate(() => ({
    ended: window.__player.engine.ended,
    trial: window.__player.trialView.displayed,
    cloth: window.__player.clothView.displayed,
    wefts: window.__player.engine.totals.wefts,
  }));
  check('engine ended on cut', stateAtCut.ended === true);
  check('cut mid-stream left some trial wefts', stateAtCut.trial > 0, `${stateAtCut.trial}`);

  await page.waitForTimeout(120);
  const firstHash = sha(await page.screenshot());
  const hashes = new Set([firstHash]);
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(480);
    hashes.add(sha(await page.screenshot()));
  }
  const afterCut = await page.evaluate(() => ({
    trial: window.__player.trialView.displayed,
    cloth: window.__player.clothView.displayed,
    wefts: window.__player.engine.totals.wefts,
  }));
  check('picture pixel-identical for 3s after cut', hashes.size === 1, `${hashes.size} distinct frame(s)`);
  check('no weft rendered after cut', afterCut.trial === stateAtCut.trial && afterCut.cloth === stateAtCut.cloth,
    `${stateAtCut.trial}/${stateAtCut.cloth} -> ${afterCut.trial}/${afterCut.cloth}`);
  check('no weft parsed after cut', afterCut.wefts === stateAtCut.wefts, `${afterCut.wefts}`);

  console.log('four-core throughput self-check');
  await page.click('#btn-sample');
  await page.waitForFunction(() => window.__player.source?.length > 0);
  await page.click('#btn-selfcheck');
  await page.waitForFunction(
    () => {
      const t = document.getElementById('thr-readout').textContent;
      return /MiB\/s/.test(t) && !/自检中/.test(t);
    },
    null,
    { timeout: 40000 },
  );
  const readout = await page.textContent('#thr-readout');
  const rate = Number((readout.match(/([\d.]+)\s*MiB\/s/) || [])[1]);
  check('four-core throughput meets 6 MiB/s', rate >= 6, readout);

  check('no page errors across the run', pageErrors.length === 0, pageErrors.join('; '));

  await page.screenshot({ path: 'docs/player.png', fullPage: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
