// Deterministic sample tape definition. This manifest is the "实织清单":
// every weft line's expected identity is fixed here before any parser runs.
//
// The remarks deliberately include the literal text "试织结束" as ordinary
// annotation, on both sides of the real tail. If a parser treats remark text
// as a command, the expected-claim comparison will fail.

export const SEGMENT_COUNT = 26;

const IDS = Array.from({ length: SEGMENT_COUNT }, (_, i) => `YG${String(i + 1).padStart(3, '0')}`);

const TRIAL_REMARKS = [
  '起织点确认',
  '试织结束',
  '张力微调后继续',
  '纬密偏松，待复核',
  '换色确认："深蓝"',
  '接口处留 2mm 余量',
  '试织结束',
  '边部纱尾清理',
  '对照标准样，色差可接受',
  '备注含反斜杠 \\ 与引号 "',
  '停车检查纬纱',
  '试织结束',
  '复核张力记录',
];

const OFFICIAL_REMARKS = [
  '正式布面首段',
  '试织结束',
  '手感确认',
  '色号对照通过',
  '备注里写"试织结束"也不算数',
  '边组织稳定',
  '试织结束',
  '连续织造',
  '送检取样',
  null,
  '终检前留样',
  '试织结束',
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildSampleManifest() {
  const rand = mulberry32(0x5eed1234);
  const segments = [];

  for (let i = 0; i < SEGMENT_COUNT; i++) {
    // Trial lengths 3..8, official lengths 4..9. Small enough to stay readable,
    // large enough that a truncated tail must not leak trial wefts.
    const trialCount = 3 + Math.floor(rand() * 6);
    const officialCount = 4 + Math.floor(rand() * 6);

    // Leading zeros are part of the identity and must survive every split.
    const trialBase = i % 3 === 0 ? 100 : 1000 + i * 7;
    const trialWefts = Array.from({ length: trialCount }, (_, k) =>
      String(trialBase + k).padStart(5, '0'),
    );
    const officialFirst = String(trialBase + trialCount).padStart(5, '0');
    const officialWefts = Array.from({ length: officialCount }, (_, k) =>
      String(trialBase + trialCount + k).padStart(5, '0'),
    );

    const trial = trialWefts.map((weftNo, k) => ({
      weftNo,
      remark: TRIAL_REMARKS[(i * 3 + k) % TRIAL_REMARKS.length],
      claim: 'TRIAL',
      zone: 'TRIAL',
    }));
    const official = officialWefts.map((weftNo, k) => ({
      weftNo,
      remark: OFFICIAL_REMARKS[(i * 5 + k) % OFFICIAL_REMARKS.length],
      claim: 'CLOTH',
      zone: 'OFFICIAL',
    }));

    segments.push({
      segmentId: IDS[i],
      declaredTrial: trialCount,
      declaredOfficial: officialCount,
      officialFirstWeft: officialFirst,
      trial,
      official,
      // Every weft in the physical order it appears on the tape.
      wefts: [...trial, ...official],
    });
  }
  return segments;
}

// The true order of wefts in the finished cloth, for the "实织清单" comparison.
export function expectedClothLedger(manifest) {
  const rows = [];
  for (const seg of manifest) {
    for (const w of seg.official) {
      rows.push({ segmentId: seg.segmentId, weftNo: w.weftNo, zone: 'OFFICIAL', claim: 'CLOTH' });
    }
  }
  return rows;
}

export function expectedTrialLedger(manifest) {
  const rows = [];
  for (const seg of manifest) {
    for (const w of seg.trial) {
      rows.push({ segmentId: seg.segmentId, weftNo: w.weftNo, zone: 'TRIAL', claim: 'TRIAL' });
    }
  }
  return rows;
}
