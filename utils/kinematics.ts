/**
 * PMC13625447 Kinematic Profiling Engine
 * Reference: "Automated vision-language framework for kinematic profiling
 * and performance diagnostics in competitive swimming" (PMC13625447)
 *
 * Implements:
 * - Eq. 6: 4-point Homography projection [X_t, Y_t, 1]^T ~= H * [u_t, v_t, 1]^T
 * - Eq. 7: Instantaneous forward velocity V_t = sqrt((dX)^2 + (dY)^2) / dt
 * - Eq. 8: Exponential Moving Average smoothing Vbar_t = gamma * V_t + (1 - gamma) * Vbar_{t-1}
 * - Phase tagging (start / swimming / turn), stroke-cycle duration drift, and
 *   structured token serialization ([KINEMATIC_STREAM]) for Vision-Language LLM diagnostics.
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

export type CalibrationMode = "homography" | "distance_markers";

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
  serializedTokens: string;
}

export interface KinematicProfileInput {
  waypoints: KinematicWaypoint[];
  calibrationMode: CalibrationMode;
  poolCorners?: Point2D[];
  calibratedLengthM?: number;
  calibratedWidthM?: number;
  emaGamma?: number;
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

export function serializeKinematicTokens(summary: Omit<KinematicSummary, "serializedTokens">): string {
  const header = [
    `[KINEMATIC_STREAM`,
    `mode=${summary.calibrationMode}`,
    `len=${summary.calibratedLengthM}m`,
    `gamma=${summary.emaGamma}`,
    `total_d=${summary.totalDistanceM}m`,
    `total_t=${summary.totalDurationSec}s`,
    `peak_v=${summary.peakVelocityMps}m/s`,
    `mean_v=${summary.meanVelocityMps}m/s`,
    `min_v=${summary.minVelocityMps}m/s`,
    `attenuation_dv=${summary.velocityAttenuationMps}m/s`,
    `stability_pct=${summary.velocityStabilityPct}%`,
    summary.meanStrokeDurationSec !== null ? `mean_t_stroke=${summary.meanStrokeDurationSec}s` : null,
    summary.strokeDurationDriftSec !== null ? `drift_dt_stroke=${summary.strokeDurationDriftSec}s` : null,
    `]`,
  ]
    .filter(Boolean)
    .join(" ");

  const lines = summary.samples.map((s) => {
    const parts = [
      `#${s.index}`,
      `t=${s.timestampSec.toFixed(2)}s`,
      `[${formatTimeMMSS(s.timestampSec)}]`,
      `d=${s.cumulativeDistanceM.toFixed(2)}m`,
      `seg_d=${s.segmentDistanceM.toFixed(2)}m`,
      `phase=${s.phase}`,
      `v_inst=${s.instantaneousVelocityMps === null ? "null" : `${s.instantaneousVelocityMps.toFixed(2)}m/s`}`,
      `v_ema=${s.emaVelocityMps === null ? "null" : `${s.emaVelocityMps.toFixed(2)}m/s`}`,
      s.strokeDurationSec === null ? null : `t_stroke=${s.strokeDurationSec.toFixed(2)}s`,
    ];
    return parts.filter(Boolean).join(" ");
  });

  return [header, ...lines, "[/KINEMATIC_STREAM]"].join("\n");
}

function finalizeKinematicSummary(input: {
  calibrationMode: CalibrationMode;
  calibratedLengthM: number;
  calibratedWidthM: number;
  emaGamma: number;
  samples: KinematicSample[];
}): KinematicSummary | null {
  const { samples, emaGamma, calibrationMode, calibratedLengthM, calibratedWidthM } = input;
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
    ? roundTo(Math.max(0, Math.min(100, (1 - stdDev / meanEma) * 100)), 1)
    : 0;

  const strokeDurations = smoothedSamples
    .map((s) => s.strokeDurationSec)
    .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d > 0);

  const meanStrokeDurationSec =
    strokeDurations.length > 0
      ? roundTo(strokeDurations.reduce((sum, d) => sum + d, 0) / strokeDurations.length, 2)
      : null;

  const strokeDurationDriftSec =
    strokeDurations.length >= 2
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
  };

  return {
    ...baseSummary,
    serializedTokens: serializeKinematicTokens(baseSummary),
  };
}

/**
 * Computes smoothed velocity & kinematic profiling metrics from Mode A video waypoints
 * using either 4-point Homography projection or manual distance markers.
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
 * Uses the entry with the highest count of valid splits (>= 2 laps required).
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
