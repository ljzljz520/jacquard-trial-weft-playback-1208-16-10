import {
  HEADER,
  LF,
  ZONE,
  splitFields,
  isWeftNumber,
  isSignature,
  isCount,
} from './tape-format.js';
import { sigHeader, sigTail, sigWeft } from './fnv.js';

export const CLAIM = Object.freeze({ TRIAL: 'TRIAL', CLOTH: 'CLOTH', VOID: 'VOID' });
export const MODE = Object.freeze({ TRIAL: 'TRIAL', OFFICIAL: 'OFFICIAL', SEALED: 'SEALED' });

export const ERROR = Object.freeze({
  HEADER_INVALID: 'HEADER_INVALID',
  HEADER_AFTER_HEADER: 'HEADER_AFTER_HEADER',
  LINE_INVALID: 'LINE_INVALID',
  LINE_TOO_LONG: 'LINE_TOO_LONG',
  UTF8_INVALID: 'UTF8_INVALID',
  UNKNOWN_RECORD: 'UNKNOWN_RECORD',
  RECORD_BEFORE_SEGMENT: 'RECORD_BEFORE_SEGMENT',
  WEFT_INVALID: 'WEFT_INVALID',
  WEFT_OUT_OF_SEQUENCE: 'WEFT_OUT_OF_SEQUENCE',
  WEFT_UNSIGNED: 'WEFT_UNSIGNED',
  TAIL_REJECTED: 'TAIL_REJECTED',
  TOO_MANY_WEFTS: 'TOO_MANY_WEFTS',
  TRUNCATED_LINE: 'TRUNCATED_LINE',
});

const MAX_LINE_BYTES = 4096;
const MAX_WEFTS_PER_SEGMENT = 4096;
const INITIAL_BUFFER = 256;

class SegmentState {
  constructor(id, declaredTrial, declaredOfficial, offset, lineNo, valid) {
    this.id = id;
    this.declaredTrial = declaredTrial;
    this.declaredOfficial = declaredOfficial;
    this.startOffset = offset;
    this.startLine = lineNo;
    this.valid = valid;
    this.mode = MODE.TRIAL;
    this.trial = [];
    this.cloth = [];
    this.voids = [];
    this.tail = null;
    this.lastTrialWeft = null;
    this.expectedOfficial = null;
    this.closed = false;
  }
}

export class TapeParser {
  constructor({ onRecord = null, onError = null, retainRecords = true, allowMultipleSegments = true } = {}) {
    this.onRecord = onRecord;
    this.onError = onError;
    this.retainRecords = retainRecords;
    this.allowMultipleSegments = allowMultipleSegments;
    this.records = [];
    this.buffer = new Uint8Array(INITIAL_BUFFER);
    this.bufferLen = 0;
    this.bufferStart = 0;
    this.streamOffset = 0;
    this.lineNo = 0;
    this.segment = null;
    this.segmentCount = 0;
    this.weftCount = 0;
    this.errorCount = 0;
    this.truncatedBytes = 0;
    this.discarding = false;
    this.ended = false;
    this.decoder = new TextDecoder('utf-8', { fatal: true });
  }

  push(chunk) {
    if (this.ended) throw new Error('TapeParser.push() called after end()');
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError('TapeParser.push() expects a Uint8Array');
    }
    const base = this.streamOffset;
    let i = 0;

    while (i < chunk.length) {
      if (this.discarding) {
        const nl = chunk.indexOf(LF, i);
        if (nl === -1) break;
        i = nl + 1;
        this.discarding = false;
        this.bufferStart = base + i;
        continue;
      }
      const nl = chunk.indexOf(LF, i);
      if (nl === -1) {
        if (this.bufferLen === 0) this.bufferStart = base + i;
        this._append(chunk, i, chunk.length);
        break;
      }
      if (this.bufferLen === 0) this.bufferStart = base + i;
      this._append(chunk, i, nl);
      if (this.discarding) {
        // The oversized line ended at this LF; only that line is dropped.
        this.discarding = false;
        this.bufferLen = 0;
        i = nl + 1;
        this.bufferStart = base + i;
        continue;
      }
      this._handleLine(this.buffer.subarray(0, this.bufferLen), this.bufferStart);
      this.bufferLen = 0;
      i = nl + 1;
      this.bufferStart = base + i;
    }
    this.streamOffset = base + chunk.length;
  }

  _append(chunk, from, to) {
    const len = to - from;
    if (len <= 0) return;
    const need = this.bufferLen + len;
    if (need > this.buffer.length) {
      if (need > MAX_LINE_BYTES) {
        this._error(ERROR.LINE_TOO_LONG, `line exceeds ${MAX_LINE_BYTES} bytes`, this.bufferStart);
        this.bufferLen = 0;
        this.discarding = true;
        return;
      }
      let cap = this.buffer.length * 2;
      while (cap < need) cap *= 2;
      const grown = new Uint8Array(cap);
      grown.set(this.buffer.subarray(0, this.bufferLen), 0);
      this.buffer = grown;
    }
    this.buffer.set(chunk.subarray(from, to), this.bufferLen);
    this.bufferLen = need;
  }

  // A trailing fragment is discarded, never parsed. That is what stops a
  // half-written end command from promoting trial wefts into the cloth zone.
  end() {
    if (this.ended) return;
    this.ended = true;
    if (this.discarding) {
      this._error(ERROR.TRUNCATED_LINE, 'discarded oversized trailing line', this.streamOffset);
      this.discarding = false;
    } else if (this.bufferLen !== 0) {
      this.truncatedBytes = this.bufferLen;
      this._error(
        ERROR.TRUNCATED_LINE,
        `discarded ${this.bufferLen} trailing byte(s) without a line feed`,
        this.bufferStart,
      );
      this.bufferLen = 0;
    }
    this._closeSegment();
  }

  _handleLine(bytes, offset) {
    this.lineNo += 1;

    if (this.lineNo === 1 && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      bytes = bytes.subarray(3);
    }
    if (bytes.length > 0 && bytes[bytes.length - 1] === 0x0d) {
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    if (bytes.length === 0) return;

    let line;
    try {
      line = this.decoder.decode(bytes);
    } catch {
      this._error(ERROR.UTF8_INVALID, 'line is not valid UTF-8', offset);
      return;
    }

    const split = splitFields(line);
    if (!split.ok) {
      this._error(ERROR.LINE_INVALID, 'malformed field quoting', offset);
      return;
    }
    const fields = split.fields;
    if (fields.length === 0) return;

    const tag = fields[0];
    if (tag.quoted) {
      this._error(ERROR.UNKNOWN_RECORD, 'record tag must not be quoted', offset);
      return;
    }

    if (tag.value === HEADER) {
      this._parseHeader(fields, offset);
      return;
    }
    if (this.segment === null) {
      this._error(ERROR.RECORD_BEFORE_SEGMENT, `record "${tag.value}" before any header`, offset);
      return;
    }
    if (this.segment.closed) {
      this._error(ERROR.RECORD_BEFORE_SEGMENT, 'record after segment close', offset);
      return;
    }

    if (tag.value === 'W') this._parseWeft(fields, offset);
    else if (tag.value === 'E') this._parseTail(fields, offset);
    else this._error(ERROR.UNKNOWN_RECORD, `unknown record "${tag.value}"`, offset);
  }

  _parseHeader(fields, offset) {
    this._closeSegment();
    if (this.segmentCount !== 0 && !this.allowMultipleSegments) {
      this._error(ERROR.HEADER_AFTER_HEADER, 'only one segment per tape', offset);
      return;
    }
    if (fields.length !== 5) {
      this._error(ERROR.HEADER_INVALID, 'header needs 5 fields', offset);
      return;
    }
    const [, idF, trialF, officialF, sigF] = fields;
    const bare = !idF.quoted && !trialF.quoted && !officialF.quoted && !sigF.quoted;
    if (!bare || !/^[A-Za-z0-9_-]{1,24}$/.test(idF.value)) {
      this._error(ERROR.HEADER_INVALID, 'bad header field', offset);
      if (bare) this._startSegment(idF.value || '?', null, null, offset, false);
      return;
    }
    if (!isCount(trialF.value) || !isCount(officialF.value) || !isSignature(sigF.value)) {
      this._error(ERROR.HEADER_INVALID, 'bad header counts or signature', offset);
      this._startSegment(idF.value, null, null, offset, false);
      return;
    }
    const trial = Number(trialF.value);
    const official = Number(officialF.value);
    if (official < 1) {
      this._error(ERROR.HEADER_INVALID, 'segment must declare at least one official weft', offset);
      this._startSegment(idF.value, trial, official, offset, false);
      return;
    }
    if (sigF.value !== sigHeader(idF.value, trial, official)) {
      this._error(ERROR.HEADER_INVALID, 'header signature mismatch', offset);
      this._startSegment(idF.value, trial, official, offset, false);
      return;
    }
    this._startSegment(idF.value, trial, official, offset, true);
  }

  _startSegment(id, declaredTrial, declaredOfficial, offset, valid) {
    this.segment = new SegmentState(id, declaredTrial, declaredOfficial, offset, this.lineNo, valid);
    this.segmentCount += 1;
    this._emit({
      kind: 'segment',
      segmentId: id,
      declaredTrial,
      declaredOfficial,
      valid,
      byteOffset: offset,
      lineNo: this.lineNo,
    });
  }

  _parseWeft(fields, offset) {
    const seg = this.segment;
    if (fields.length !== 3 && fields.length !== 4) {
      this._error(ERROR.LINE_INVALID, 'weft line needs 3 or 4 fields', offset);
      return;
    }
    const [, weftF, sigF, remarkF] = fields;
    if (weftF.quoted || sigF.quoted) {
      this._error(ERROR.LINE_INVALID, 'weft number and signature must be bare', offset);
      return;
    }
    if (remarkF && !remarkF.quoted) {
      this._error(ERROR.LINE_INVALID, 'remarks must be quoted', offset);
      return;
    }
    if (!isWeftNumber(weftF.value) || !isSignature(sigF.value)) {
      this._error(ERROR.WEFT_INVALID, 'bad weft number or signature', offset);
      return;
    }
    const remark = remarkF ? remarkF.value : null;
    // Remark bytes are never interpreted as commands. Only the record line's
    // position relative to a committed tail decides a weft's zone.
    if (sigF.value !== sigWeft(seg.id, weftF.value, remark)) {
      this._error(ERROR.WEFT_UNSIGNED, 'weft signature mismatch', offset);
      return;
    }
    if (seg.trial.length + seg.cloth.length + seg.voids.length >= MAX_WEFTS_PER_SEGMENT) {
      this._error(ERROR.TOO_MANY_WEFTS, 'segment weft limit reached', offset);
      return;
    }

    if (seg.mode === MODE.TRIAL) {
      let claim = seg.valid ? CLAIM.TRIAL : CLAIM.VOID;
      const n = Number(weftF.value);
      const expected = seg.lastTrialWeft === null ? n : Number(seg.lastTrialWeft) + 1;
      if (!seg.valid) {
        this._error(ERROR.HEADER_INVALID, 'weft in a segment with a rejected header', offset);
      } else if (n !== expected) {
        this._error(ERROR.WEFT_OUT_OF_SEQUENCE, `trial weft ${weftF.value} not contiguous`, offset);
        claim = CLAIM.VOID;
      }
      seg.lastTrialWeft = weftF.value;
      const rec = this._weftRecord(seg, ZONE.TRIAL, claim, weftF.value, remark, offset);
      if (claim === CLAIM.TRIAL) seg.trial.push(rec);
      else seg.voids.push(rec);
      this._emit(rec);
      return;
    }

    if (seg.mode === MODE.OFFICIAL) {
      let claim = CLAIM.CLOTH;
      if (weftF.value !== seg.expectedOfficial) {
        this._error(
          ERROR.WEFT_OUT_OF_SEQUENCE,
          `official weft ${weftF.value} does not match expected ${seg.expectedOfficial}`,
          offset,
        );
        claim = CLAIM.VOID;
      }
      const rec = this._weftRecord(seg, ZONE.OFFICIAL, claim, weftF.value, remark, offset);
      if (claim === CLAIM.CLOTH) {
        seg.cloth.push(rec);
        seg.expectedOfficial = String(Number(seg.expectedOfficial) + 1).padStart(5, '0');
        if (seg.cloth.length === seg.declaredOfficial) seg.mode = MODE.SEALED;
      } else {
        seg.voids.push(rec);
      }
      this._emit(rec);
      return;
    }

    // Once sealed, any further weft has no valid slot; it is rejected, never
    // appended to the finished surface.
    this._error(ERROR.TOO_MANY_WEFTS, 'weft after the declared official total was reached', offset);
  }

  _weftRecord(seg, zone, claim, weftNo, remark, offset) {
    return {
      kind: 'weft',
      segmentId: seg.id,
      zone,
      claim,
      weftNo,
      remark,
      byteOffset: offset,
      lineNo: this.lineNo,
    };
  }

  _parseTail(fields, offset) {
    const seg = this.segment;
    if (fields.length !== 4) {
      this._error(ERROR.TAIL_REJECTED, 'tail needs 4 fields', offset);
      return;
    }
    const [, firstF, countF, sigF] = fields;
    if (firstF.quoted || countF.quoted || sigF.quoted) {
      this._error(ERROR.TAIL_REJECTED, 'tail fields must be bare', offset);
      return;
    }
    if (!isWeftNumber(firstF.value) || !isCount(countF.value) || !isSignature(sigF.value)) {
      this._error(ERROR.TAIL_REJECTED, 'bad tail field', offset);
      return;
    }
    if (seg.mode !== MODE.TRIAL) {
      this._error(ERROR.TAIL_REJECTED, 'tail only valid once, in the trial zone', offset);
      return;
    }
    if (!seg.valid) {
      this._error(ERROR.TAIL_REJECTED, 'segment header was rejected', offset);
      return;
    }
    const trialCount = Number(countF.value);
    if (trialCount !== seg.trial.length || trialCount !== seg.declaredTrial) {
      this._error(
        ERROR.TAIL_REJECTED,
        `tail declares ${trialCount} trial weft(s), observed ${seg.trial.length}`,
        offset,
      );
      return;
    }
    if (seg.voids.length !== 0) {
      this._error(ERROR.TAIL_REJECTED, 'segment already contains invalid wefts', offset);
      return;
    }
    if (seg.expectedOfficial === null && seg.declaredOfficial < 1) {
      this._error(ERROR.TAIL_REJECTED, 'segment declares no official wefts', offset);
      return;
    }
    if (seg.lastTrialWeft !== null && Number(firstF.value) !== Number(seg.lastTrialWeft) + 1) {
      this._error(ERROR.TAIL_REJECTED, 'first official weft is not contiguous with the trial run', offset);
      return;
    }
    if (sigF.value !== sigTail(seg.id, firstF.value, trialCount)) {
      this._error(ERROR.TAIL_REJECTED, 'tail signature mismatch', offset);
      return;
    }

    seg.mode = MODE.OFFICIAL;
    seg.expectedOfficial = firstF.value;
    seg.tail = {
      kind: 'tail',
      segmentId: seg.id,
      firstOfficialWeft: firstF.value,
      trialCount,
      byteOffset: offset,
      lineNo: this.lineNo,
    };
    this._emit(seg.tail);
  }

  _closeSegment() {
    const seg = this.segment;
    if (seg === null || seg.closed) return;
    seg.closed = true;
    const complete =
      seg.valid &&
      seg.mode === MODE.SEALED &&
      seg.trial.length === seg.declaredTrial &&
      seg.cloth.length === seg.declaredOfficial;
    this._emit({
      kind: 'segment-close',
      segmentId: seg.id,
      complete,
      mode: seg.mode,
      trialCount: seg.trial.length,
      clothCount: seg.cloth.length,
      voidCount: seg.voids.length,
      tailCommitted: seg.tail !== null,
      byteOffset: this.streamOffset,
      lineNo: this.lineNo,
    });
  }

  _emit(rec) {
    if (this.retainRecords) this.records.push(rec);
    if (rec.kind === 'weft') this.weftCount += 1;
    if (this.onRecord) this.onRecord(rec);
  }

  _error(code, message, offset) {
    this.errorCount += 1;
    const rec = { kind: 'error', code, message, byteOffset: offset, lineNo: this.lineNo };
    if (this.retainRecords) this.records.push(rec);
    if (this.onError) this.onError(rec);
  }
}

export function parseTape(bytes, options = {}) {
  const parser = new TapeParser(options);
  parser.push(bytes);
  parser.end();
  return parser;
}

export function claimsByWeft(parser) {
  const out = [];
  for (const rec of parser.records) {
    if (rec.kind === 'weft') {
      out.push({
        segmentId: rec.segmentId,
        weftNo: rec.weftNo,
        claim: rec.claim,
        zone: rec.zone,
        remark: rec.remark,
        byteOffset: rec.byteOffset,
      });
    }
  }
  return out;
}
