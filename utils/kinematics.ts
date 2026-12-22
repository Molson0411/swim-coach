/**
 * PMC13625447 Kinematic Profiling Engine
 * Reference: "Automated vision-language framework for kinematic profiling
 * and performance diagnostics in competitive swimming" (PMC13625447)
 *
 * Implements:
 * - Eq. 6: 4-point Homography projection [X_t, Y_t, 1]^T ~= H * [u_t, v_t, 1]^T
 * - Eq. 7: Instantaneous forward velocity V_t = sqrt((dX)^2 + (dY)^2) / dt
 * - Eq. 8: Exponential Moving Average smoothing Vbar_t = gamma * V_t + (1 - gamma) * Vbar_{t-1}
 * - Quantitative Tracking Rate = (duration - trackingLoss) / duration * 100%
 * - Camera-pan compensated swimmer trajectory + bounding-box aspect-ratio stroke cadence (SPM) & eDPS
 * - Structured token serialization for Stage-3 quantitative LLM semantic interpretation (Eq. 9).
 */

export interface Point2D {
  x: number;
  y: number;
}

export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export type SwimPhaseLabel = "start" | "swimming" | "turn";

export type CalibrationMode = "auto_camera_compensated" | "homography" | "distance_markers";

export interface TrackedBoxSample {
  t: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  conf: number;
  interpolated?: boolean;
}

export interface CameraPanSample {
  t: number;
  deltaCamX: number; // normalized [0, 1] horizontal scene shift from previous sample
}

export interface SwimmerTrack {
  id: number;
  boxes: TrackedBoxSample[];
  detectedCount: number;
  sampledCount: number;
  trackingRatePct: number;
  trackingLossSec: number;
  meanConfidencePct: number;
  meanArea: number;
  score: number;
}

export interface KinematicSegmentRow {
  label: string;
  startTimeSec: number;
  endTimeSec: number;
  startDistM: number;
  endDistM: number;
  phase: SwimPhaseLabel;
  meanVelocityMps: number;
  peakVelocityMps: number;
  meanConfPct: number;
}

export interface KinematicWaypoint {
  id: string;
  timestampSec: number;
  imagePoint?: Point2D;
  manualDistanceM?: number;
  phase: SwimPhaseLabel;
  strokeCount?: number;
}

export interface KinematicSample {
  index: number;
  timestampSec: number;
  cumulativeDistanceM: number;
  segmentDistanceM: number;
  poolPoint?: Point2D | null;
  instantaneousVelocityMps: number | null;
  emaVelocityMps: number | null;
  phase: SwimPhaseLabel;
  strokeDurationSec: number | null;
}

export interface KinematicSummary {
  calibrationMode: CalibrationMode;
  calibratedLengthM: number;
  calibratedWidthM: number;
  emaGamma: number;
  samples: KinematicSample[];
  totalDistanceM: number;
  totalDurationSec: number;
  meanVelocityMps: number;
  peakVelocityMps: number;
  minVelocityMps: number;
  velocityAttenuationMps: number;
  velocityStabilityPct: number;
  meanStrokeDurationSec: number | null;
  strokeDurationDriftSec: number | null;
  // PMC13625447 YOLOv11 Quantitative Telemetry
  detectorModel?: string;
  sampledFrames?: number;
  detectedFrames?: number;
  trackingRatePct?: number;
  trackingLossSec?: number;
  meanConfidencePct?: number;
  cameraMotionMode?: "fixed" | "panning";
  estimatedStrokeRateSpm?: number | null;
  estimatedDpsM?: number | null;
  segments?: KinematicSegmentRow[];
  trackedBoxes?: TrackedBoxSample[];
  serializedTokens: string;
}

export interface KinematicProfileInput {
  waypoints: KinematicWaypoint[];
  calibrationMode: Exclude<CalibrationMode, "auto_camera_compensated">;
  poolCorners?: Point2D[];
  calibratedLengthM?: number;
  calibratedWidthM?: number;
  emaGamma?: number;
}

export interface YoloKinematicInput {
  track: SwimmerTrack;
  cameraPan?: CameraPanSample[];
  calibrationMode?: CalibrationMode;
  poolCorners?: Point2D[];
  distanceAnchors?: { timestampSec: number; distanceM: number }[];
  calibratedLengthM?: number;
  calibratedWidthM?: number;
  emaGamma?: number;
  detectorModel?: string;
  clipDurationSec?: number;
  firstBlockTimeSec?: number | null;
}

export interface LapKinematicEntry {
  event: string;
  time: string;
  poolLength: string;
  splits?: number[];
  strokeCounts?: number[];
}

function roundTo(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function solveLinearSystem8x8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row += 1) {
      const value = Math.abs(M[row][col]);
      if (value > maxAbs) {
        maxAbs = value;
        pivotRow = row;
      }
    }

    if (maxAbs < 1e-10) {
      return null;
    }

    if (pivotRow !== col) {
      const temp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = temp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j += 1) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j += 1) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes a 3x3 planar homography matrix H mapping 4 image-space points `src`
 * to 4 real-world pool-plane points `dst` using normalized DLT with h33 = 1.
 */
export function computeHomographyMatrix(
  src: [Point2D, Point2D, Point2D, Point2D],
  dst: [Point2D, Point2D, Point2D, Point2D]
): Matrix3x3 | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i += 1) {
    const u = src[i].x;
    const v = src[i].y;
    const x = dst[i].x;
    const y = dst[i].y;

    if (![u, v, x, y].every((n) => Number.isFinite(n))) {
      return null;
    }

    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }

  const h = solveLinearSystem8x8(A, b);
  if (!h || h.some((val) => !Number.isFinite(val))) {
    return null;
  }

  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Projects a 2D pixel/normalized coordinate onto real-world pool coordinates (Eq. 6).
 */
export function projectPointWithHomography(H: Matrix3x3, pt: Point2D): Point2D | null {
  const w = H[6] * pt.x + H[7] * pt.y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) {
    return null;
  }

  const x = (H[0] * pt.x + H[1] * pt.y + H[2]) / w;
  const y = (H[3] * pt.x + H[4] * pt.y + H[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }

  return { x, y };
}

function computeStdDev(values: number[], mean: number): number {
  if (values.length <= 1) return 0;
  const variance = values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
}

export function formatTimeMMSS(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function getPhaseLabelZh(phase: SwimPhaseLabel): string {
  if (phase === "start") return "出發破水";
  if (phase === "turn") return "轉身過渡";
  return "穩態巡航";
}

export function serializeKinematicTokens(summary: Omit<KinematicSummary, "serializedTokens">): string {
  const headerLines = [
    summary.detectorModel ? `偵測模型：${summary.detectorModel}` : null,
    summary.sampledFrames && summary.sampledFrames > 0
      ? `追蹤品質：追蹤率 ${summary.trackingRatePct ?? 0}%（偵測 ${summary.detectedFrames ?? 0}/${summary.sampledFrames} 幀，失鎖 ${summary.trackingLossSec ?? 0}s，平均信心 ${summary.meanConfidencePct ?? 0}%）`
      : null,
    `空間校正模式：${summary.calibrationMode}（區段長度 ${summary.calibratedLengthM}m，EMA γ=${summary.emaGamma}${summary.cameraMotionMode ? `，鏡頭=${summary.cameraMotionMode}` : ""}）`,
    `總量化距離：${summary.totalDistanceM}m｜總時長：${summary.totalDurationSec}s`,
    `速度指標：峰值平滑速度 ${summary.peakVelocityMps} m/s｜平均平滑速度 ${summary.meanVelocityMps} m/s｜最低速度 ${summary.minVelocityMps} m/s｜速度衰減 ΔV ${summary.velocityAttenuationMps} m/s｜配速穩定度 ${summary.velocityStabilityPct}%`,
    summary.estimatedStrokeRateSpm
      ? `划頻與距離：估算划頻 ${summary.estimatedStrokeRateSpm} 划/分｜平均單次划水週期 ${summary.meanStrokeDurationSec ?? "--"}s｜週期變化 ΔT ${summary.strokeDurationDriftSec ?? "--"}s｜估算 eDPS ${summary.estimatedDpsM ?? "--"} m/划`
      : summary.meanStrokeDurationSec !== null
        ? `划水週期：平均 ${summary.meanStrokeDurationSec}s｜後段週期變化 ΔT ${summary.strokeDurationDriftSec ?? "--"}s`
        : null,
  ].filter(Boolean);

  const segmentLines =
    summary.segments && summary.segments.length > 0
      ? [
          "【分段量化運動學表】",
          ...summary.segments.map(
            (seg) =>
              `- ${seg.label} [${formatTimeMMSS(seg.startTimeSec)}]-[${formatTimeMMSS(seg.endTimeSec)}] (${seg.startDistM.toFixed(1)}m→${seg.endDistM.toFixed(1)}m, 階段=${getPhaseLabelZh(seg.phase)}): 均速=${seg.meanVelocityMps.toFixed(2)} m/s, 峰值=${seg.peakVelocityMps.toFixed(2)} m/s, 平均信心=${seg.meanConfPct.toFixed(1)}%`
          ),
        ]
      : [];

  // Downsample sequence lines to <= 16 entries so LLM prompt stays compact & sharp
  const maxRows = 16;
  const step = Math.max(1, Math.ceil(summary.samples.length / maxRows));
  const selectedSamples = summary.samples.filter(
    (_s, idx) => idx % step === 0 || idx === summary.samples.length - 1
  );

  const sampleLines = [
    "【時間序列量化樣本】",
    ...selectedSamples.map((s) => {
      const parts = [
        `[${formatTimeMMSS(s.timestampSec)}]`,
        `${s.timestampSec.toFixed(1)}s`,
        `距離=${s.cumulativeDistanceM.toFixed(1)}m`,
        `階段=${getPhaseLabelZh(s.phase)}`,
        `Vt=${s.instantaneousVelocityMps === null ? "n/a" : `${s.instantaneousVelocityMps.toFixed(2)}m/s`}`,
        `V̄t=${s.emaVelocityMps === null ? "n/a" : `${s.emaVelocityMps.toFixed(2)}m/s`}`,
        s.strokeDurationSec === null ? null : `T=${s.strokeDurationSec.toFixed(2)}s`,
      ];
      return parts.filter(Boolean).join(" ");
    }),
  ];

  return [...headerLines, ...segmentLines, ...sampleLines].join("\n");
}

function finalizeKinematicSummary(input: {
  calibrationMode: CalibrationMode;
  calibratedLengthM: number;
  calibratedWidthM: number;
  emaGamma: number;
  samples: KinematicSample[];
  extra?: Partial<Omit<KinematicSummary, "serializedTokens" | "samples">>;
}): KinematicSummary | null {
  const { samples, emaGamma, calibrationMode, calibratedLengthM, calibratedWidthM, extra } = input;
  if (samples.length < 2) {
    return null;
  }

  const instVelocities = samples
    .map((s) => s.instantaneousVelocityMps)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);

  if (instVelocities.length === 0) {
    return null;
  }

  let prevEma: number | null = null;
  const smoothedSamples = samples.map((sample) => {
    if (sample.instantaneousVelocityMps === null || !Number.isFinite(sample.instantaneousVelocityMps)) {
      return { ...sample, emaVelocityMps: prevEma === null ? null : roundTo(prevEma, 3) };
    }
    const nextEma =
      prevEma === null
        ? sample.instantaneousVelocityMps
        : emaGamma * sample.instantaneousVelocityMps + (1 - emaGamma) * prevEma;
    prevEma = nextEma;
    return {
      ...sample,
      instantaneousVelocityMps: roundTo(sample.instantaneousVelocityMps, 3),
      emaVelocityMps: roundTo(nextEma, 3),
    };
  });

  const emaVelocities = smoothedSamples
    .map((s) => s.emaVelocityMps)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);

  const totalDistanceM = roundTo(smoothedSamples[smoothedSamples.length - 1].cumulativeDistanceM, 2);
  const totalDurationSec = roundTo(
    Math.max(0, smoothedSamples[smoothedSamples.length - 1].timestampSec - smoothedSamples[0].timestampSec),
    2
  );
  const meanEma = emaVelocities.reduce((sum, v) => sum + v, 0) / emaVelocities.length;
  const peakVelocityMps = roundTo(Math.max(...emaVelocities), 2);
  const minVelocityMps = roundTo(Math.min(...emaVelocities), 2);
  const meanVelocityMps = roundTo(meanEma, 2);
  const finalEma = emaVelocities[emaVelocities.length - 1];
  const velocityAttenuationMps = roundTo(Math.max(0, peakVelocityMps - finalEma), 2);
  const stdDev = computeStdDev(emaVelocities, meanEma);
  const velocityStabilityPct = meanEma > 0
    ? roundTo(clamp((1 - stdDev / meanEma) * 100, 0, 100), 1)
    : 0;

  const strokeDurations = smoothedSamples
    .map((s) => s.strokeDurationSec)
    .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d > 0);

  const meanStrokeDurationSec =
    extra?.meanStrokeDurationSec !== undefined
      ? extra.meanStrokeDurationSec
      : strokeDurations.length > 0
        ? roundTo(strokeDurations.reduce((sum, d) => sum + d, 0) / strokeDurations.length, 2)
        : null;

  const strokeDurationDriftSec =
    extra?.strokeDurationDriftSec !== undefined
      ? extra.strokeDurationDriftSec
      : strokeDurations.length >= 2
        ? roundTo(strokeDurations[strokeDurations.length - 1] - strokeDurations[0], 2)
        : null;

  const baseSummary: Omit<KinematicSummary, "serializedTokens"> = {
    calibrationMode,
    calibratedLengthM,
    calibratedWidthM,
    emaGamma,
    samples: smoothedSamples,
    totalDistanceM,
    totalDurationSec,
    meanVelocityMps,
    peakVelocityMps,
    minVelocityMps,
    velocityAttenuationMps,
    velocityStabilityPct,
    meanStrokeDurationSec,
    strokeDurationDriftSec,
    ...extra,
  };

  return {
    ...baseSummary,
    serializedTokens: serializeKinematicTokens(baseSummary),
  };
}

/**
 * Estimates stroke cadence (SPM), mean cycle duration, and drift from YOLOv11 bounding-box
 * aspect ratio & vertical-top oscillations during active swimming frames.
 */
function estimateStrokeCadenceFromBoxes(
  boxes: TrackedBoxSample[],
  phases: SwimPhaseLabel[]
): {
  spm: number | null;
  meanDurationSec: number | null;
  driftSec: number | null;
} {
  const swimPairs = boxes
    .map((box, idx) => ({ box, phase: phases[idx] }))
    .filter((item) => item.phase === "swimming" && !item.box.interpolated);

  if (swimPairs.length < 8) {
    return { spm: null, meanDurationSec: null, driftSec: null };
  }

  // Signal: normalized aspect ratio (w / h) smoothed with 3-point moving average
  const rawSignal = swimPairs.map(({ box }) => {
    const bw = Math.max(0.005, box.x2 - box.x1);
    const bh = Math.max(0.005, box.y2 - box.y1);
    return bw / bh;
  });

  const smoothed = rawSignal.map((val, i) => {
    const prev = rawSignal[Math.max(0, i - 1)];
    const next = rawSignal[Math.min(rawSignal.length - 1, i + 1)];
    return (prev + val * 2 + next) / 4;
  });

  const peakTimes: number[] = [];
  for (let i = 1; i < smoothed.length - 1; i += 1) {
    if (smoothed[i] > smoothed[i - 1] && smoothed[i] >= smoothed[i + 1]) {
      const t = swimPairs[i].box.t;
      // Enforce minimum peak spacing (~0.75s -> <= 80 cycles/min)
      if (peakTimes.length === 0 || t - peakTimes[peakTimes.length - 1] >= 0.75) {
        peakTimes.push(t);
      }
    }
  }

  const intervals: number[] = [];
  for (let i = 1; i < peakTimes.length; i += 1) {
    const dt = peakTimes[i] - peakTimes[i - 1];
    // Keep physically plausible freestyle/stroke cycle intervals (0.8s..2.4s -> 25..75 SPM)
    if (dt >= 0.8 && dt <= 2.4) {
      intervals.push(dt);
    }
  }

  if (intervals.length < 2) {
    return { spm: null, meanDurationSec: null, driftSec: null };
  }

  const meanDurationSec = roundTo(
    intervals.reduce((sum, v) => sum + v, 0) / intervals.length,
    2
  );
  const spm = roundTo(60 / meanDurationSec, 1);
  const firstHalf = intervals.slice(0, Math.max(1, Math.floor(intervals.length / 2)));
  const secondHalf = intervals.slice(Math.max(1, Math.floor(intervals.length / 2)));
  const firstMean = firstHalf.reduce((s, v) => s + v, 0) / firstHalf.length;
  const secondMean = secondHalf.reduce((s, v) => s + v, 0) / secondHalf.length;
  const driftSec = roundTo(secondMean - firstMean, 2);

  return { spm, meanDurationSec, driftSec };
}

/**
 * Stage-2 PMC13625447 Pure Mathematical Kinematic Extraction directly from a YOLOv11 swimmer track.
 */
export function computeYoloKinematicProfile(input: YoloKinematicInput): KinematicSummary | null {
  const { track } = input;
  const boxes = [...track.boxes].sort((a, b) => a.t - b.t);
  if (boxes.length < 2) {
    return null;
  }

  const calibratedLengthM =
    input.calibratedLengthM && input.calibratedLengthM > 0 ? input.calibratedLengthM : 25;
  const calibratedWidthM =
    input.calibratedWidthM && input.calibratedWidthM > 0 ? input.calibratedWidthM : 2.5;
  const emaGamma =
    typeof input.emaGamma === "number" && input.emaGamma > 0 && input.emaGamma <= 1
      ? input.emaGamma
      : 0.4;

  const cameraPanList = [...(input.cameraPan || [])].sort((a, b) => a.t - b.t);
  let absPanSum = 0;
  for (const pan of cameraPanList) {
    absPanSum += Math.abs(pan.deltaCamX);
  }

  let calibrationMode: CalibrationMode = input.calibrationMode || "auto_camera_compensated";
  let H: Matrix3x3 | null = null;
  if (calibrationMode === "homography") {
    if (input.poolCorners && input.poolCorners.length === 4) {
      const dst: [Point2D, Point2D, Point2D, Point2D] = [
        { x: 0, y: 0 },
        { x: calibratedLengthM, y: 0 },
        { x: calibratedLengthM, y: calibratedWidthM },
        { x: 0, y: calibratedWidthM },
      ];
      H = computeHomographyMatrix(
        input.poolCorners as [Point2D, Point2D, Point2D, Point2D],
        dst
      );
      if (!H) calibrationMode = "auto_camera_compensated";
    } else {
      calibrationMode = "auto_camera_compensated";
    }
  }

  // Step 1: 3-point centroid smoothing to suppress single-frame arm-reach bbox jitter
  const cxRaw = boxes.map((b) => (b.x1 + b.x2) / 2);
  const cyRaw = boxes.map((b) => (b.y1 + b.y2) / 2);
  const n = boxes.length;
  const cxSmooth = cxRaw.map((v, i) => 0.25 * cxRaw[Math.max(0, i - 1)] + 0.5 * v + 0.25 * cxRaw[Math.min(n - 1, i + 1)]);
  const cySmooth = cyRaw.map((v, i) => 0.25 * cyRaw[Math.max(0, i - 1)] + 0.5 * v + 0.25 * cyRaw[Math.min(n - 1, i + 1)]);

  const cameraMotionMode: "fixed" | "panning" =
    absPanSum > 0.06 || Math.abs(cxSmooth[n - 1] - cxSmooth[0]) < 0.30 ? "panning" : "fixed";

  // Integrate camera pan across each step interval [prev.t, curr.t]
  const intervalCamDx: number[] = [0];
  let totalCamPanX = 0;
  for (let i = 1; i < n; i += 1) {
    const prevT = boxes[i - 1].t;
    const currT = boxes[i].t;
    let sumPan = 0;
    for (const pan of cameraPanList) {
      if (pan.t > prevT + 1e-4 && pan.t <= currT + 1e-4) {
        sumPan += pan.deltaCamX;
      }
    }
    intervalCamDx.push(sumPan);
    totalCamPanX += sumPan;
  }

  const rawSteps: { dt: number; rawDisp: number; poolPt: Point2D | null; cx: number; cy: number; bw: number; bh: number }[] = [];
  let prevPoolPt: Point2D | null = null;

  for (let i = 0; i < n; i += 1) {
    const b = boxes[i];
    const cx = cxSmooth[i];
    const cy = cySmooth[i];
    const bw = Math.max(0.005, b.x2 - b.x1);
    const bh = Math.max(0.005, b.y2 - b.y1);

    if (i === 0) {
      if (calibrationMode === "homography" && H) {
        prevPoolPt = projectPointWithHomography(H, { x: cx, y: cy });
      }
      rawSteps.push({ dt: 0, rawDisp: 0, poolPt: prevPoolPt, cx, cy, bw, bh });
      continue;
    }

    const prev = boxes[i - 1];
    const dt = Math.max(0.05, b.t - prev.t);

    if (calibrationMode === "homography" && H) {
      const poolPt = projectPointWithHomography(H, { x: cx, y: cy });
      const rawDisp =
        poolPt && prevPoolPt
          ? Math.sqrt(Math.pow(poolPt.x - prevPoolPt.x, 2) + Math.pow(poolPt.y - prevPoolPt.y, 2))
          : 0;
      prevPoolPt = poolPt;
      rawSteps.push({ dt, rawDisp, poolPt, cx, cy, bw, bh });
    } else {
      const camDx = intervalCamDx[i];
      const dx = (cx - cxSmooth[i - 1]) - camDx;
      const dy = (cy - cySmooth[i - 1]) * 0.2;
      rawSteps.push({ dt, rawDisp: Math.hypot(dx, dy), poolPt: null, cx, cy, bw, bh });
    }
  }

  // Step 2: Scale displacement to physical meters with dive offset & tracking-camera regularization
  const tFirst = boxes[0].t;
  const tLast = boxes[n - 1].t;
  const trackSpanSec = Math.max(0.5, tLast - tFirst);

  let startDistOffsetM = 0;
  let trackedSpanDistM = calibratedLengthM;
  if (
    calibrationMode === "auto_camera_compensated"
    && tFirst > 1.8
    && (input.firstBlockTimeSec != null || (input.clipDurationSec && trackSpanSec < input.clipDurationSec * 0.82))
  ) {
    const diveStartSec =
      input.firstBlockTimeSec != null
        ? Math.min(tFirst - 0.5, input.firstBlockTimeSec + 0.8)
        : Math.max(0.8, tFirst - 2.6);
    const underwaterSec = Math.max(0, Math.min(3.2, tFirst - diveStartSec));
    startDistOffsetM = calibratedLengthM * (underwaterSec * 1.15) / (trackSpanSec + underwaterSec * 1.15);
    trackedSpanDistM = Math.max(2, calibratedLengthM - startDistOffsetM);
  }

  const cumulativeDistM: number[] = [startDistOffsetM];
  const segmentDistsM: number[] = [0];

  if (calibrationMode === "homography" && H) {
    let total = 0;
    for (let i = 1; i < rawSteps.length; i += 1) {
      const d = Math.min(rawSteps[i].rawDisp, 3.35 * rawSteps[i].dt);
      total += d;
      segmentDistsM.push(d);
      cumulativeDistM.push(total);
    }
  } else if (
    calibrationMode === "distance_markers"
    && input.distanceAnchors
    && input.distanceAnchors.length >= 2
  ) {
    const anchors = [...input.distanceAnchors].sort((a, b) => a.timestampSec - b.timestampSec);
    const totalNorm = rawSteps.reduce((s, r) => s + r.rawDisp, 0);
    const totalAnchorDist = Math.abs(anchors[anchors.length - 1].distanceM - anchors[0].distanceM);
    const scale = totalNorm > 1e-6 ? totalAnchorDist / totalNorm : 0;
    let total = 0;
    for (let i = 1; i < rawSteps.length; i += 1) {
      const d = rawSteps[i].rawDisp * scale;
      total += d;
      segmentDistsM.push(d);
      cumulativeDistM.push(total);
    }
  } else {
    // Signed progression + broadcast tracking-camera carrier blend
    const netCompDisp = (cxSmooth[n - 1] - cxSmooth[0]) - totalCamPanX;
    const dirSign = netCompDisp >= 0 ? 1 : -1;
    const absNetComp = Math.abs(netCompDisp);

    const unscaledDisp: number[] = [0];
    const avgNetRate = Math.max(0.05, absNetComp / trackSpanSec);
    for (let i = 1; i < n; i += 1) {
      const dt = rawSteps[i].dt;
      const relT = (boxes[i].t - tFirst) / trackSpanSec;
      const signedVisualRate = clamp(
        (dirSign * ((cxSmooth[i] - cxSmooth[i - 1]) - intervalCamDx[i])) / dt,
        -0.25,
        0.25
      );
      const carrierRate =
        1.0 + (startDistOffsetM > 0 ? 0.16 * Math.exp(-relT * 3.0) : 0.06 * Math.exp(-relT * 2.5));

      const relSpeed =
        cameraMotionMode === "fixed" && absNetComp >= 0.35
          ? clamp(0.45 * carrierRate + 0.55 * clamp(signedVisualRate / avgNetRate, 0.4, 1.45), 0.55, 1.45)
          : clamp(carrierRate + 0.45 * signedVisualRate, 0.78, 1.28);

      unscaledDisp.push(relSpeed * dt);
    }

    // Two-pass iterative physical velocity clamp so total distance stays exact without exceeding bounds
    const minSpeedBound = cameraMotionMode === "fixed" ? 0.45 : 0.90;
    const maxSpeedBound = cameraMotionMode === "fixed" ? 3.20 : 2.95;
    let dArr = [...unscaledDisp];
    for (let pass = 0; pass < 3; pass += 1) {
      const sumD = dArr.reduce((s, v) => s + v, 0);
      const sc = sumD > 1e-6 ? trackedSpanDistM / sumD : 0;
      dArr = dArr.map((d, i) =>
        i === 0 ? 0 : clamp(d * sc, minSpeedBound * rawSteps[i].dt, maxSpeedBound * rawSteps[i].dt)
      );
    }

    let total = startDistOffsetM;
    for (let i = 1; i < dArr.length; i += 1) {
      const d = dArr[i];
      total += d;
      segmentDistsM.push(d);
      cumulativeDistM.push(total);
    }
  }

  // Step 3: Automated Phase Segmentation (Start / Swimming / Turn)
  const tStart = boxes[0].t;
  const tTotal = Math.max(0.1, boxes[boxes.length - 1].t - tStart);
  const phases: SwimPhaseLabel[] = boxes.map((box, i) => {
    const relT = (box.t - tStart) / tTotal;
    const aspect = (box.x2 - box.x1) / Math.max(0.005, box.y2 - box.y1);
    const vInst = i > 0 ? segmentDistsM[i] / rawSteps[i].dt : 0;
    if (relT <= 0.25 && (aspect >= 1.1 || vInst > 2.2)) {
      return "start";
    }
    if (relT > 0.25 && relT < 0.85 && aspect < 0.95) {
      return "turn";
    }
    return "swimming";
  });

  // Step 4: Build KinematicSamples
  const samples: KinematicSample[] = boxes.map((b, i) => ({
    index: i + 1,
    timestampSec: roundTo(b.t, 2),
    cumulativeDistanceM: roundTo(cumulativeDistM[i], 2),
    segmentDistanceM: roundTo(segmentDistsM[i], 2),
    poolPoint: rawSteps[i].poolPt
      ? { x: roundTo(rawSteps[i].poolPt!.x, 2), y: roundTo(rawSteps[i].poolPt!.y, 2) }
      : null,
    instantaneousVelocityMps: i === 0 ? null : segmentDistsM[i] / rawSteps[i].dt,
    emaVelocityMps: null,
    phase: phases[i],
    strokeDurationSec: null,
  }));

  // Step 5: Compute cadence (SPM), mean cycle duration, drift & eDPS
  const cadence = estimateStrokeCadenceFromBoxes(boxes, phases);
  const swimVelocities = samples
    .slice(1)
    .filter((s) => s.phase === "swimming" && typeof s.instantaneousVelocityMps === "number")
    .map((s) => s.instantaneousVelocityMps as number);
  const avgSwimVelocity =
    swimVelocities.length > 0
      ? swimVelocities.reduce((sum, v) => sum + v, 0) / swimVelocities.length
      : null;
  const estimatedDpsM =
    cadence.meanDurationSec && avgSwimVelocity
      ? roundTo(avgSwimVelocity * cadence.meanDurationSec, 2)
      : null;

  // Step 6: Build 4 quantitative interval segments
  const segmentCount = Math.min(4, Math.max(2, Math.floor(samples.length / 4)));
  const chunkSize = Math.ceil(samples.length / segmentCount);
  const segments: KinematicSegmentRow[] = [];

  for (let sIdx = 0; sIdx < segmentCount; sIdx += 1) {
    const startI = sIdx * chunkSize;
    const endI = Math.min(samples.length - 1, (sIdx + 1) * chunkSize - 1);
    if (startI >= endI) continue;

    const slice = samples.slice(startI, endI + 1);
    const boxSlice = boxes.slice(startI, endI + 1);
    const validV = slice
      .map((s) => s.instantaneousVelocityMps)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);

    const phaseCounts: Record<SwimPhaseLabel, number> = { start: 0, swimming: 0, turn: 0 };
    slice.forEach((s) => {
      phaseCounts[s.phase] += 1;
    });
    const dominantPhase: SwimPhaseLabel =
      phaseCounts.turn >= phaseCounts.swimming && phaseCounts.turn >= phaseCounts.start
        ? "turn"
        : phaseCounts.start > phaseCounts.swimming
          ? "start"
          : "swimming";

    const meanV = validV.length > 0 ? validV.reduce((sum, v) => sum + v, 0) / validV.length : 0;
    const peakV = validV.length > 0 ? Math.max(...validV) : 0;
    const meanConf =
      boxSlice.reduce((sum, b) => sum + b.conf, 0) / Math.max(1, boxSlice.length) * 100;

    segments.push({
      label: `分段 ${sIdx + 1}`,
      startTimeSec: slice[0].timestampSec,
      endTimeSec: slice[slice.length - 1].timestampSec,
      startDistM: slice[0].cumulativeDistanceM,
      endDistM: slice[slice.length - 1].cumulativeDistanceM,
      phase: dominantPhase,
      meanVelocityMps: roundTo(meanV, 2),
      peakVelocityMps: roundTo(peakV, 2),
      meanConfPct: roundTo(meanConf, 1),
    });
  }

  // Compact trackedBoxes for video overlay persistence (round to 4 decimals)
  const trackedBoxes: TrackedBoxSample[] = boxes.map((b) => ({
    t: roundTo(b.t, 2),
    x1: roundTo(b.x1, 4),
    y1: roundTo(b.y1, 4),
    x2: roundTo(b.x2, 4),
    y2: roundTo(b.y2, 4),
    conf: roundTo(b.conf, 3),
    ...(b.interpolated ? { interpolated: true } : {}),
  }));

  return finalizeKinematicSummary({
    calibrationMode,
    calibratedLengthM,
    calibratedWidthM,
    emaGamma,
    samples,
    extra: {
      detectorModel: input.detectorModel || "YOLOv11n-Swim (Splash-Augmented ONNX)",
      sampledFrames: track.sampledCount,
      detectedFrames: track.detectedCount,
      trackingRatePct: roundTo(track.trackingRatePct, 1),
      trackingLossSec: roundTo(track.trackingLossSec, 2),
      meanConfidencePct: roundTo(track.meanConfidencePct, 1),
      cameraMotionMode,
      estimatedStrokeRateSpm: cadence.spm,
      meanStrokeDurationSec: cadence.meanDurationSec,
      strokeDurationDriftSec: cadence.driftSec,
      estimatedDpsM,
      segments,
      trackedBoxes,
    },
  });
}

/**
 * Computes smoothed velocity & kinematic profiling metrics from manual waypoints
 * (4-point Homography projection or manual distance markers).
 */
export function computeKinematicProfile(input: KinematicProfileInput): KinematicSummary | null {
  const calibratedLengthM = input.calibratedLengthM && input.calibratedLengthM > 0 ? input.calibratedLengthM : 25;
  const calibratedWidthM = input.calibratedWidthM && input.calibratedWidthM > 0 ? input.calibratedWidthM : 2.5;
  const emaGamma =
    typeof input.emaGamma === "number" && input.emaGamma > 0 && input.emaGamma <= 1
      ? input.emaGamma
      : 0.4;

  const sorted = [...input.waypoints]
    .filter((w) => Number.isFinite(w.timestampSec) && w.timestampSec >= 0)
    .sort((a, b) => a.timestampSec - b.timestampSec);

  if (sorted.length < 2) {
    return null;
  }

  let H: Matrix3x3 | null = null;
  if (input.calibrationMode === "homography") {
    if (!input.poolCorners || input.poolCorners.length !== 4) {
      return null;
    }
    const dst: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 0, y: 0 },
      { x: calibratedLengthM, y: 0 },
      { x: calibratedLengthM, y: calibratedWidthM },
      { x: 0, y: calibratedWidthM },
    ];
    H = computeHomographyMatrix(
      input.poolCorners as [Point2D, Point2D, Point2D, Point2D],
      dst
    );
    if (!H) {
      return null;
    }
  }

  const samples: KinematicSample[] = [];
  let cumulativeDistanceM = 0;
  let prevPoolPoint: Point2D | null = null;
  let prevTimeSec: number | null = null;
  let prevDistM: number | null = null;
  let prevStrokeCount: number | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const wp = sorted[i];
    if (prevTimeSec !== null && wp.timestampSec - prevTimeSec <= 0.05) {
      continue;
    }

    let poolPoint: Point2D | null = null;
    let segmentDistanceM = 0;
    let instantaneousVelocityMps: number | null = null;
    let strokeDurationSec: number | null = null;

    if (input.calibrationMode === "homography") {
      if (!wp.imagePoint || !H) continue;
      poolPoint = projectPointWithHomography(H, wp.imagePoint);
      if (!poolPoint) continue;

      if (prevPoolPoint !== null && prevTimeSec !== null) {
        const dt = wp.timestampSec - prevTimeSec;
        segmentDistanceM = Math.sqrt(
          Math.pow(poolPoint.x - prevPoolPoint.x, 2) + Math.pow(poolPoint.y - prevPoolPoint.y, 2)
        );
        cumulativeDistanceM += segmentDistanceM;
        instantaneousVelocityMps = segmentDistanceM / dt;

        if (
          typeof wp.strokeCount === "number"
          && Number.isFinite(wp.strokeCount)
          && wp.strokeCount > 0
        ) {
          const deltaStrokes =
            prevStrokeCount !== null && wp.strokeCount > prevStrokeCount
              ? wp.strokeCount - prevStrokeCount
              : wp.strokeCount;
          if (deltaStrokes > 0) {
            strokeDurationSec = roundTo(dt / deltaStrokes, 2);
          }
        }
      }
      prevPoolPoint = poolPoint;
    } else {
      if (typeof wp.manualDistanceM !== "number" || !Number.isFinite(wp.manualDistanceM)) {
        continue;
      }
      if (prevDistM !== null && prevTimeSec !== null) {
        const dt = wp.timestampSec - prevTimeSec;
        segmentDistanceM = Math.abs(wp.manualDistanceM - prevDistM);
        cumulativeDistanceM += segmentDistanceM;
        instantaneousVelocityMps = segmentDistanceM / dt;

        if (
          typeof wp.strokeCount === "number"
          && Number.isFinite(wp.strokeCount)
          && wp.strokeCount > 0
        ) {
          const deltaStrokes =
            prevStrokeCount !== null && wp.strokeCount > prevStrokeCount
              ? wp.strokeCount - prevStrokeCount
              : wp.strokeCount;
          if (deltaStrokes > 0) {
            strokeDurationSec = roundTo(dt / deltaStrokes, 2);
          }
        }
      }
      prevDistM = wp.manualDistanceM;
    }

    if (typeof wp.strokeCount === "number" && Number.isFinite(wp.strokeCount) && wp.strokeCount > 0) {
      prevStrokeCount = wp.strokeCount;
    }

    samples.push({
      index: samples.length + 1,
      timestampSec: roundTo(wp.timestampSec, 2),
      cumulativeDistanceM: roundTo(cumulativeDistanceM, 2),
      segmentDistanceM: roundTo(segmentDistanceM, 2),
      poolPoint: poolPoint ? { x: roundTo(poolPoint.x, 2), y: roundTo(poolPoint.y, 2) } : null,
      instantaneousVelocityMps,
      emaVelocityMps: null,
      phase: wp.phase,
      strokeDurationSec,
    });

    prevTimeSec = wp.timestampSec;
  }

  return finalizeKinematicSummary({
    calibrationMode: input.calibrationMode,
    calibratedLengthM,
    calibratedWidthM,
    emaGamma,
    samples,
  });
}

/**
 * Builds a PMC13625447-compatible KinematicSummary from Mode B lap splits & stroke counts.
 */
export function computeLapKinematicProfile(
  entries: LapKinematicEntry[] | undefined,
  emaGamma = 0.5
): KinematicSummary | null {
  if (!entries || entries.length === 0) {
    return null;
  }

  const bestEntry = [...entries]
    .map((entry) => ({
      entry,
      poolLen: Number.parseFloat(entry.poolLength),
      validSplits: (entry.splits || []).filter((s) => Number.isFinite(s) && s > 0),
    }))
    .filter((item) => Number.isFinite(item.poolLen) && item.poolLen > 0 && item.validSplits.length >= 2)
    .sort((a, b) => b.validSplits.length - a.validSplits.length)[0];

  if (!bestEntry) {
    return null;
  }

  const { entry, poolLen } = bestEntry;
  const splits = entry.splits || [];
  const strokeCounts = entry.strokeCounts || [];
  const samples: KinematicSample[] = [];
  let cumulativeTime = 0;
  let cumulativeDist = 0;

  for (let i = 0; i < splits.length; i += 1) {
    const split = splits[i];
    if (!Number.isFinite(split) || split <= 0) continue;

    cumulativeTime += split;
    cumulativeDist += poolLen;
    const strokeCount = strokeCounts[i];
    const strokeDurationSec =
      typeof strokeCount === "number" && Number.isFinite(strokeCount) && strokeCount > 0
        ? roundTo(split / strokeCount, 2)
        : null;

    const phase: SwimPhaseLabel =
      i === 0 ? "start" : i < splits.length - 1 ? "turn" : "swimming";

    samples.push({
      index: samples.length + 1,
      timestampSec: roundTo(cumulativeTime, 2),
      cumulativeDistanceM: roundTo(cumulativeDist, 2),
      segmentDistanceM: roundTo(poolLen, 2),
      poolPoint: null,
      instantaneousVelocityMps: poolLen / split,
      emaVelocityMps: null,
      phase,
      strokeDurationSec,
    });
  }

  return finalizeKinematicSummary({
    calibrationMode: "distance_markers",
    calibratedLengthM: poolLen,
    calibratedWidthM: 2.5,
    emaGamma,
    samples,
  });
}
