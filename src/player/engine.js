import { TapeParser, CLAIM, MODE } from '../core/parser.js';
import { ZONE } from '../core/tape-format.js';

const NOTE_MARK = '试织结束';
const MAX_SEGMENT_SUMMARIES = 26;
const MAX_LOG = 40;
const MAX_PENDING_COLUMNS = 8192;
const MAX_RECENT = 40;

function emptyTotals() {
  return {
    bytes: 0,
    records: 0,
    wefts: 0,
    trial: 0,
    cloth: 0,
    voids: 0,
    segments: 0,
    complete: 0,
    tailCommits: 0,
    flaggedNotes: 0,
    errors: 0,
  };
}

// DOM-free playback model. It owns the state machine and a compact view of the
// fabric; rendering is a pure function of snapshots so the screen can never
// advance on its own after the feed stops.
export class PlayerEngine {
  constructor({ trackColumns = true, maxLog = MAX_LOG } = {}) {
    this.trackColumns = trackColumns;
    this.maxLog = maxLog;
    this.totals = emptyTotals();
    this.current = null;
    this.segments = [];
    this.log = [];
    this.pendingColumns = [];
    this.recentTrial = [];
    this.recentCloth = [];
    this.revision = 0;
    this.ended = false;
    this.startedAt = 0;
    this.parser = new TapeParser({
      retainRecords: false,
      allowMultipleSegments: true,
      onRecord: (rec) => this._onRecord(rec),
      onError: (rec) => this._onError(rec),
    });
  }

  ingest(bytes) {
    if (this.ended) return;
    this.totals.bytes += bytes.length;
    this.parser.push(bytes);
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.parser.end();
    this.revision += 1;
  }

  reset() {
    this.totals = emptyTotals();
    this.current = null;
    this.segments = [];
    this.log = [];
    this.pendingColumns = [];
    this.recentTrial = [];
    this.recentCloth = [];
    this.revision += 1;
    this.ended = false;
    this.startedAt = 0;
    this.parser = new TapeParser({
      retainRecords: false,
      allowMultipleSegments: true,
      onRecord: (rec) => this._onRecord(rec),
      onError: (rec) => this._onError(rec),
    });
  }

  // Optional coarse "what the eye has seen" counters for low-rate feeds. The
  // authoritative counts always come from totals, never from rendering.
  consumeColumns() {
    if (this.pendingColumns.length === 0) return this.pendingColumns;
    const out = this.pendingColumns;
    this.pendingColumns = [];
    return out;
  }

  drainColumns() {
    return this.consumeColumns();
  }

  _pushLog(entry) {
    this.log.push(entry);
    if (this.log.length > this.maxLog) this.log.splice(0, this.log.length - this.maxLog);
  }

  _onRecord(rec) {
    this.totals.records += 1;
    this.revision += 1;

    switch (rec.kind) {
      case 'segment': {
        const summary = {
          segmentId: rec.segmentId,
          mode: MODE.TRIAL,
          declaredTrial: rec.declaredTrial,
          declaredOfficial: rec.declaredOfficial,
          trial: 0,
          cloth: 0,
          voidCount: 0,
          tailCommitted: false,
          complete: false,
          flaggedNotes: 0,
          validHeader: rec.valid,
        };
        this.current = summary;
        this.segments.push(summary);
        if (this.segments.length > MAX_SEGMENT_SUMMARIES) {
          this.segments.splice(0, this.segments.length - MAX_SEGMENT_SUMMARIES);
        }
        this.totals.segments += 1;
        this._pushLog({
          type: 'segment',
          text: `段 ${rec.segmentId} 开始 · 声明试织 ${rec.declaredTrial} 纬 / 正式 ${rec.declaredOfficial} 纬`,
          segmentId: rec.segmentId,
        });
        break;
      }
      case 'weft': {
        this.totals.wefts += 1;
        const off = rec.zone === ZONE.OFFICIAL;
        if (rec.claim === CLAIM.TRIAL) this.totals.trial += 1;
        else if (rec.claim === CLAIM.CLOTH) this.totals.cloth += 1;
        else this.totals.voids += 1;

        if (this.current && this.current.segmentId === rec.segmentId) {
          if (rec.claim === CLAIM.TRIAL) this.current.trial += 1;
          else if (rec.claim === CLAIM.CLOTH) this.current.cloth += 1;
          else this.current.voidCount += 1;
          if (rec.remark && rec.remark.includes(NOTE_MARK)) {
            this.current.flaggedNotes += 1;
            if (rec.claim !== CLAIM.VOID) this.totals.flaggedNotes += 1;
          }
        }

        const flagged = Boolean(rec.remark && rec.remark.includes(NOTE_MARK));
        this._pushLog({
          type: 'weft',
          zone: rec.zone,
          claim: rec.claim,
          weftNo: rec.weftNo,
          segmentId: rec.segmentId,
          remark: rec.remark,
          flagged,
          text: `${off ? '布面' : '试纬'} ${rec.weftNo}`,
        });

        if (this.trackColumns) {
          const code = rec.claim === CLAIM.VOID ? 2 : off ? 1 : 0;
          this.pendingColumns.push(code);
          if (this.pendingColumns.length > MAX_PENDING_COLUMNS) {
            this.pendingColumns.splice(0, this.pendingColumns.length - MAX_PENDING_COLUMNS);
          }
        }

        const row = {
          segmentId: rec.segmentId,
          weftNo: rec.weftNo,
          remark: rec.remark,
          flagged,
          claim: rec.claim,
          zone: rec.zone,
        };
        if (off) {
          this.recentCloth.push(row);
          if (this.recentCloth.length > MAX_RECENT) this.recentCloth.shift();
        } else {
          this.recentTrial.push(row);
          if (this.recentTrial.length > MAX_RECENT) this.recentTrial.shift();
        }
        break;
      }
      case 'tail': {
        this.totals.tailCommits += 1;
        if (this.current) {
          this.current.tailCommitted = true;
          this.current.mode = MODE.OFFICIAL;
          this.current.firstOfficialWeft = rec.firstOfficialWeft;
        }
        this._pushLog({
          type: 'tail',
          text: `尾符确认 · 转正式布面，首纬 ${rec.firstOfficialWeft}`,
          segmentId: rec.segmentId,
        });
        break;
      }
      case 'segment-close': {
        const target = this.segments[this.segments.length - 1];
        if (target && target.segmentId === rec.segmentId) {
          target.cloth = rec.clothCount;
          target.complete = rec.complete;
          target.mode = rec.complete ? MODE.SEALED : rec.mode;
          target.tailCommitted = rec.tailCommitted;
        }
        if (rec.complete) this.totals.complete += 1;
        this._pushLog({
          type: 'close',
          text: `段 ${rec.segmentId} ${rec.complete ? '封卷完成' : '结束（未完成）'} · 试织 ${rec.trialCount} / 正式 ${rec.clothCount}`,
          segmentId: rec.segmentId,
        });
        break;
      }
      default:
        break;
    }
  }

  _onError(rec) {
    this.totals.errors += 1;
    this.revision += 1;
    this._pushLog({
      type: 'error',
      text: `拒收 ${rec.code} · ${rec.message}`,
      code: rec.code,
    });
  }

  snapshot() {
    return {
      revision: this.revision,
      ended: this.ended,
      totals: { ...this.totals },
      current: this.current ? { ...this.current } : null,
      segments: this.segments.map((s) => ({ ...s })),
      recentTrial: this.recentTrial.slice(),
      recentCloth: this.recentCloth.slice(),
      log: this.log.slice(-this.maxLog),
      pendingColumns: this.pendingColumns.length,
    };
  }
}
