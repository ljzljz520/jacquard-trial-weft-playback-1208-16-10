import { PlayerEngine } from './engine.js';
import { PlaybackClock } from './clock.js';
import { FabricView } from './fabric-view.js';

const SAMPLE_URL = 'samples/tape.wrp';
const RATES = {
  demo: 2 * 1024,
  six: 6 * 1024 * 1024,
  instant: Infinity,
};
const CHUNK_MS = 100;
const MAX_LIST_ROWS = 40;

const $ = (id) => document.getElementById(id);

class PlayerApp {
  constructor() {
    this.engine = new PlayerEngine({ trackColumns: true });
    this.trialView = new FabricView($('canvas-trial'));
    this.clothView = new FabricView($('canvas-cloth'));
    this.clock = new PlaybackClock({ onFrame: () => this._onFrame() });
    this.source = null;
    this.cursor = 0;
    this.rate = RATES.demo;
    this.rateName = 'demo';
    this.feedOpen = false;
    this.feedTimer = 0;
    this.rows = { trial: [], cloth: [] };
    this.rendered = { trial: 0, cloth: 0 };
    this.lastRev = -1;
    this.pendingBytes = 0;
    this.droppedAt = 0;
    this.stats = { bytesSinceSample: 0, sampleAt: performance.now() };
    this._wire();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        this.trialView.render();
        this.clothView.render();
      });
    }
  }

  _wire() {
    $('file-input').addEventListener('change', (e) => this._onFile(e));
    $('btn-sample').addEventListener('click', () => this.loadSample());
    $('btn-start').addEventListener('click', () => this.startFeed());
    $('btn-cut').addEventListener('click', () => this.cut());
    $('btn-reset').addEventListener('click', () => this.reset());
    $('btn-clear').addEventListener('click', () => this._clearLog());
    $('btn-selfcheck').addEventListener('click', () => this.runSelfCheck());
    $('rate-select').addEventListener('change', (e) => {
      this.rateName = e.target.value;
      this.rate = RATES[this.rateName];
      if (this.feedOpen) this._restartFeedTimer();
    });
    $('speed-range').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      this.clock.setInterval(96 - v * 8);
    });
  }

  _resize() {
    for (const [view, id] of [[this.trialView, 'canvas-trial'], [this.clothView, 'canvas-cloth']]) {
      const el = $(id);
      const rect = el.parentElement.getBoundingClientRect();
      view.resize(rect.width, rect.height);
    }
  }

  async loadSample() {
    this._setStatus('载入样例样带…');
    const res = await fetch(SAMPLE_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`sample fetch failed: ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    this._setSource(bytes, '样例样带 · 26 段');
  }

  _onFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    file.arrayBuffer().then((buf) => this._setSource(new Uint8Array(buf), file.name));
  }

  _setSource(bytes, label) {
    this.reset(true);
    this.source = bytes;
    this.cursor = 0;
    $('btn-start').disabled = false;
    $('btn-reset').disabled = false;
    this._setStatus(`${label} · ${bytes.length} 字节 · 就绪`);
    $('status-note').textContent = '备注里的“试织结束”只是注释，不触发状态切换。';
  }

  startFeed() {
    if (!this.source || this.feedOpen) return;
    this.feedOpen = true;
    this.droppedAt = 0;
    this.clock.start();
    $('btn-start').disabled = true;
    $('btn-cut').disabled = false;
    $('btn-sample').disabled = true;
    this._setInputState('on', '喂入中');
    this._scheduleTick(0);
  }

  _scheduleTick(delay) {
    clearTimeout(this.feedTimer);
    this.feedTimer = setTimeout(() => this._tick(), delay);
  }

  _restartFeedTimer() {
    if (this.feedOpen) this._scheduleTick(0);
  }

  _tick() {
    if (!this.feedOpen || !this.source) return;
    const remaining = this.source.length - this.cursor;
    if (remaining <= 0) {
      this._finishFeed('样带读完');
      return;
    }
    let take;
    if (this.rate === Infinity) take = remaining;
    else take = Math.min(remaining, Math.max(1, Math.ceil((this.rate * CHUNK_MS) / 1000)));
    const chunk = this.source.subarray(this.cursor, this.cursor + take);
    this.cursor += take;
    this.engine.ingest(chunk);
    this.stats.bytesSinceSample += take;
    this.pendingBytes = this.source.length - this.cursor;
    if (this.rate === Infinity) {
      this._scheduleTick(0);
    } else {
      this._scheduleTick(CHUNK_MS);
    }
  }

  _finishFeed(reason) {
    this.feedOpen = false;
    clearTimeout(this.feedTimer);
    this.engine.end();
    this.clock.stop();
    // Flush whatever is already buffered exactly once, then freeze. Nothing
    // schedules another frame after this, so the picture cannot keep growing.
    this._drainAll();
    $('btn-cut').disabled = true;
    $('btn-sample').disabled = false;
    if (reason === '掐断') this._setInputState('bad', '已掐断');
    else this._setInputState('on', '读毕');
    this._render(true);
  }

  // User-initiated stop. The feed closes immediately, the parser drops any
  // partial trailing command, and no further bytes are accepted.
  cut() {
    if (!this.feedOpen) return;
    this.droppedAt = this.cursor;
    this._finishFeed('掐断');
    this._setStatus(`已掐断 · 已喂 ${this.cursor} / ${this.source.length} 字节，画面冻结`);
  }

  reset(silent = false) {
    this.feedOpen = false;
    clearTimeout(this.feedTimer);
    this.clock.stop();
    this.engine.reset();
    this.trialView.clear();
    this.clothView.clear();
    this.rows = { trial: [], cloth: [] };
    this.rendered = { trial: 0, cloth: 0 };
    this.lastRev = -1;
    this.source = null;
    this.cursor = 0;
    this.pendingBytes = 0;
    this.droppedAt = 0;
    $('trial-list').replaceChildren();
    $('cloth-list').replaceChildren();
    $('btn-start').disabled = true;
    $('btn-cut').disabled = true;
    $('btn-sample').disabled = false;
    this._setInputState('idle', '待机');
    this._renderCards(this.engine.snapshot());
    if (!silent) this._setStatus('已重置');
  }

  _onFrame() {
    if (this.engine.ended) {
      this._drainAll();
      this._render();
      return false;
    }
    this._drainAll();
    this._render();
    return true;
  }

  _drainAll() {
    const codes = this.engine.drainColumns();
    if (codes.length === 0) return;
    let trial = 0;
    let cloth = 0;
    const trialCodes = [];
    const clothCodes = [];
    for (const c of codes) {
      if (c === 0) {
        trial++;
        trialCodes.push(c);
      } else if (c === 1) {
        cloth++;
        clothCodes.push(c);
      }
    }
    if (trialCodes.length) this.trialView.append(trialCodes);
    if (clothCodes.length) this.clothView.append(clothCodes);
    if (trialCodes.length) this.trialView.render();
    if (clothCodes.length) this.clothView.render();
    this.rendered.trial = this.trialView.displayed;
    this.rendered.cloth = this.clothView.displayed;
    $('trial-shown').textContent = fmt(this.rendered.trial);
    $('cloth-shown').textContent = fmt(this.rendered.cloth);
    void trial;
    void cloth;
  }

  _render(force = false) {
    const snap = this.engine.snapshot();
    if (!force && snap.revision === this.lastRev) return false;
    this.lastRev = snap.revision;
    this._renderCards(snap);
    return true;
  }

  _renderCards(snap) {
    const t = snap.totals;
    $('trial-count').textContent = fmt(t.trial);
    $('trial-void').textContent = fmt(t.voids);
    $('cloth-count').textContent = fmt(t.cloth);
    $('cloth-done').textContent = `${t.complete} / 26`;
    $('cloth-state').textContent = `${fmt(t.cloth)} 纬`;
    $('flag-state').textContent = t.flaggedNotes > 0 ? `${t.flaggedNotes} 条 · 仅记录` : '仅记录';

    this._renderRows('trial-list', snap.recentTrial);
    this._renderRows('cloth-list', snap.recentCloth);
    this._renderLog(snap.log);

    const cur = snap.current;
    const seam = $('seam-text');
    const seamSub = $('seam-sub');
    const label = seam.parentElement;
    if (cur) {
      if (cur.tailCommitted) {
        seam.textContent = `尾符已确认 · 段 ${cur.segmentId}`;
        seamSub.textContent = `正式首纬 ${cur.firstOfficialWeft ?? '—'}`;
        label.classList.add('committed');
      } else {
        seam.textContent = `尾符未确认 · 段 ${cur.segmentId}`;
        seamSub.textContent = '正式首纬 —';
        label.classList.remove('committed');
      }
    } else {
      seam.textContent = '尾符未确认';
      seamSub.textContent = '正式首纬 —';
      label.classList.remove('committed');
    }

    const fsm = $('fsm-state');
    const chip = $('chip-fsm');
    if (!cur) {
      fsm.textContent = '空闲';
      chip.className = 'chip idle';
    } else if (cur.tailCommitted) {
      fsm.textContent = cur.complete ? `封卷 · ${cur.segmentId}` : `正式 · ${cur.segmentId}`;
      chip.className = 'chip on';
    } else {
      fsm.textContent = `试织 · ${cur.segmentId}`;
      chip.className = 'chip warn';
    }

    $('trial-shown').textContent = fmt(this.rendered.trial);
    $('cloth-shown').textContent = fmt(this.rendered.cloth);
  }

  _renderRows(listId, rows) {
    const list = $(listId);
    const frag = document.createDocumentFragment();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const li = document.createElement('li');
      if (r.claim === 'VOID') li.className = 'void';
      else if (r.flagged) li.className = 'flag';
      const no = document.createElement('span');
      no.className = 'no';
      no.textContent = r.weftNo;
      const remark = document.createElement('span');
      remark.className = r.flagged ? 'remark flag' : 'remark';
      remark.textContent = r.remark ?? '—';
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = r.claim === 'VOID' ? '拒收' : r.claim === 'CLOTH' ? '布面' : '试纬';
      li.append(no, remark, tag);
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  _renderLog(entries) {
    const list = $('log');
    const frag = document.createDocumentFragment();
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const li = document.createElement('li');
      let cls = '';
      if (e.type === 'weft') cls = `weft-${e.zone === 'OFFICIAL' ? 'cloth' : e.claim === 'VOID' ? 'void' : 'trial'}`;
      else if (e.type === 'error') cls = 'error';
      else if (e.type === 'tail') cls = 'tail';
      else if (e.type === 'close') cls = 'close';
      li.className = cls;
      li.textContent = e.text;
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  _setInputState(kind, text) {
    const chip = $('chip-input');
    chip.className = `chip ${kind}`;
    $('input-state').textContent = text;
  }

  _setStatus(text) {
    $('status-text').textContent = text;
  }

  _clearLog() {
    $('log').replaceChildren();
  }

  runSelfCheck() {
    if (!this.source) {
      $('thr-readout').textContent = '需先载入样带';
      return;
    }
    const workers = 4;
    const target = 6;
    const targetBytes = 24 * 1024 * 1024;
    const btn = $('btn-selfcheck');
    btn.disabled = true;
    $('thr-readout').textContent = '自检中…';

    const script = new URL('./thru-worker.js', import.meta.url);
    const total = Math.ceil(targetBytes / this.source.length) * this.source.length;
    const per = Math.ceil(total / workers);
    const jobs = [];
    for (let w = 0; w < workers; w++) {
      jobs.push(
        new Promise((resolve, reject) => {
          const worker = new Worker(script, { type: 'module' });
          worker.onmessage = (e) => {
            if (e.data.error) reject(new Error(e.data.error));
            else resolve(e.data);
            worker.terminate();
          };
          worker.onerror = (e) => reject(new Error(e.message || 'worker error'));
          worker.postMessage({
            start: w * per,
            end: Math.min((w + 1) * per, total),
            targetBytes,
            url: new URL(SAMPLE_URL, location.href).href,
          });
        }),
      );
    }

    const t0 = performance.now();
    Promise.all(jobs)
      .then((parts) => {
        const elapsed = performance.now() - t0;
        const bytes = parts.reduce((n, p) => n + p.bytes, 0);
        const errors = parts.reduce((n, p) => n + p.errors, 0);
        const rate = bytes / 1048576 / (elapsed / 1000);
        const ok = rate >= target;
        $('thr-readout').textContent = `${rate.toFixed(1)} MiB/s · ${ok ? '达标' : '未达标'}`;
        this._setStatus(
          `吞吐自检 · 4 核 ${rate.toFixed(1)} MiB/s（门槛 ${target} MiB/s）· ` +
            `${parts.reduce((n, p) => n + p.wefts, 0)} 纬 · 拒收 ${errors}`,
        );
      })
      .catch((err) => {
        $('thr-readout').textContent = `自检失败：${err.message}`;
      })
      .finally(() => {
        btn.disabled = false;
      });
  }
}

function fmt(n) {
  return n.toLocaleString('zh-CN');
}

const app = new PlayerApp();
window.__player = app;
