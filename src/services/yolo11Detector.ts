import * as ort from "onnxruntime-web/wasm";
import type { CameraPanSample, SwimmerTrack, TrackedBoxSample } from "../../utils/kinematics";

const MODEL_INPUT_SIZE = 640;
const HIGH_CONF_THRESHOLD = 0.28;
const LOW_CONF_THRESHOLD = 0.16;
const NMS_IOU_THRESHOLD = 0.45;
const MAX_TRACK_GAP_SEC = 2.5;

export const YOLO11_MODEL_LABEL = "YOLOv11n-Swim (Splash-Augmented ONNX)";

export interface YoloRawDetection {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  conf: number;
}

export interface YoloDetectionResult {
  detectorModel: string;
  durationSec: number;
  clipDurationSec: number;
  firstBlockTimeSec: number | null;
  sampleFps: number;
  sampledFrames: number;
  tracks: SwimmerTrack[];
  cameraPan: CameraPanSample[];
}

export interface YoloDetectOptions {
  videoUrl: string;
  startSec?: number;
  endSec?: number;
  sampleFps?: number;
  maxFrames?: number;
  onProgress?: (completed: number, total: number, stage: string) => void;
  signal?: AbortSignal;
}

let sessionPromise: Promise<ort.InferenceSession> | null = null;

function configureOrtWasm() {
  const baseUrl = import.meta.env.BASE_URL || "/";
  ort.env.wasm.wasmPaths = `${baseUrl}ort/`;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
}

export async function getYoloSession(): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    configureOrtWasm();
    const baseUrl = import.meta.env.BASE_URL || "/";
    const modelUrl = `${baseUrl}models/yolo11n-swim.onnx`;
    sessionPromise = ort.InferenceSession.create(modelUrl, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    }).catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

function computeIoU(a: YoloRawDetection, b: YoloRawDetection): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  return inter / Math.max(1e-6, areaA + areaB - inter);
}

function applyNms(boxes: YoloRawDetection[], iouThreshold: number): YoloRawDetection[] {
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf);
  const keep: YoloRawDetection[] = [];
  for (const box of sorted) {
    if (keep.every((k) => computeIoU(k, box) < iouThreshold)) {
      keep.push(box);
    }
  }
  return keep;
}

function decodeYoloOutput(
  data: Float32Array,
  dims: readonly number[],
  scale: number,
  padX: number,
  padY: number,
  origW: number,
  origH: number
): YoloRawDetection[] {
  // Expected shape: [1, 5, 8400] (cx, cy, w, h, conf)
  const channels = dims[1] || 5;
  const numAnchors = dims[2] || 8400;
  if (channels < 5 || numAnchors < 1) return [];

  const candidates: YoloRawDetection[] = [];
  for (let i = 0; i < numAnchors; i += 1) {
    const conf = data[4 * numAnchors + i];
    if (conf < LOW_CONF_THRESHOLD) continue;

    const cx = data[0 * numAnchors + i];
    const cy = data[1 * numAnchors + i];
    const bw = data[2 * numAnchors + i];
    const bh = data[3 * numAnchors + i];

    const x1 = ((cx - bw / 2) - padX) / scale / origW;
    const y1 = ((cy - bh / 2) - padY) / scale / origH;
    const x2 = ((cx + bw / 2) - padX) / scale / origW;
    const y2 = ((cy + bh / 2) - padY) / scale / origH;

    const cx1 = Math.max(0, Math.min(1, x1));
    const cy1 = Math.max(0, Math.min(1, y1));
    const cx2 = Math.max(0, Math.min(1, x2));
    const cy2 = Math.max(0, Math.min(1, y2));
    if (cx2 - cx1 < 0.008 || cy2 - cy1 < 0.01) continue;

    candidates.push({ x1: cx1, y1: cy1, x2: cx2, y2: cy2, conf });
  }

  return applyNms(candidates, NMS_IOU_THRESHOLD);
}

/**
 * Estimates 1D horizontal camera pan (normalized fraction of frame width)
 * using grayscale cross-correlation on mid-horizontal background band (avoiding static scoreboards).
 */
function estimateHorizontalPan(
  prevStrip: Float32Array | null,
  currStrip: Float32Array,
  stripW: number,
  stripH: number
): number {
  if (!prevStrip) return 0;

  // Compute mean horizontal gradient to avoid spurious shifts on featureless ceiling/water
  let gradSum = 0;
  let gradCount = 0;
  for (let y = 0; y < stripH; y += 2) {
    const rowOffset = y * stripW;
    for (let x = 1; x < stripW; x += 2) {
      gradSum += Math.abs(currStrip[rowOffset + x] - currStrip[rowOffset + x - 1]);
      gradCount += 1;
    }
  }
  const meanGrad = gradCount > 0 ? gradSum / gradCount : 0;
  if (meanGrad < 2.0) return 0;

  const maxShift = Math.floor(stripW * 0.12);
  let bestShift = 0;
  let bestSad = Number.POSITIVE_INFINITY;

  for (let shift = -maxShift; shift <= maxShift; shift += 1) {
    let sad = 0;
    let count = 0;
    const xStart = Math.max(0, -shift);
    const xEnd = Math.min(stripW, stripW - shift);
    if (xEnd - xStart < stripW * 0.5) continue;

    for (let y = 0; y < stripH; y += 2) {
      const rowOffset = y * stripW;
      for (let x = xStart; x < xEnd; x += 2) {
        sad += Math.abs(prevStrip[rowOffset + x] - currStrip[rowOffset + x + shift]);
        count += 1;
      }
    }
    const meanSad = count > 0 ? sad / count : Number.POSITIVE_INFINITY;
    if (meanSad < bestSad) {
      bestSad = meanSad;
      bestShift = shift;
    }
  }

  return bestShift / stripW;
}

function isUprightStarterOnBlock(d: { x1: number; y1: number; x2: number; y2: number }): boolean {
  const bw = Math.max(1e-4, d.x2 - d.x1);
  const bh = Math.max(1e-4, d.y2 - d.y1);
  return bw / bh < 0.42 && bh > 0.20;
}

/**
 * Post-pass fragment stitcher: merges split swimmer tracklets across splash/breakout gaps
 * in both fixed and panning broadcast cameras, and interpolates short internal gaps (<= 1.2s).
 */
function stitchTrackFragments(
  tracks: InternalTrack[],
  effectiveFps: number,
  maxGapSec: number
): InternalTrack[] {
  const candidates = tracks
    .filter((tr) => tr.boxes.length >= 2)
    .map((tr) => ({
      ...tr,
      boxes: [...tr.boxes].sort((a, b) => a.t - b.t),
    }))
    .sort((a, b) => a.boxes[0].t - b.boxes[0].t);

  const merged: InternalTrack[] = [];
  for (const trB of candidates) {
    let bestTarget: InternalTrack | null = null;
    let bestCost = Number.POSITIVE_INFINITY;

    const firstB = trB.boxes[0];
    const cxB = (firstB.x1 + firstB.x2) / 2;
    const cyB = (firstB.y1 + firstB.y2) / 2;
    const areaB = Math.max(1e-6, (firstB.x2 - firstB.x1) * (firstB.y2 - firstB.y1));

    for (const trA of merged) {
      const lastA = trA.boxes[trA.boxes.length - 1];
      const gap = firstB.t - lastA.t;
      if (gap <= 0 || gap > maxGapSec) continue;

      const cxA = (lastA.x1 + lastA.x2) / 2;
      const cyA = (lastA.y1 + lastA.y2) / 2;
      const areaA = Math.max(1e-6, (lastA.x2 - lastA.x1) * (lastA.y2 - lastA.y1));
      const areaRatio = Math.max(areaA, areaB) / Math.min(areaA, areaB);

      if (Math.abs(cyB - cyA) <= 0.22 && Math.abs(cxB - cxA) <= 0.35 && areaRatio <= 2.8) {
        const cost = gap * 0.2 + Math.hypot(cxB - cxA, cyB - cyA);
        if (cost < bestCost) {
          bestCost = cost;
          bestTarget = trA;
        }
      }
    }

    if (bestTarget) {
      bestTarget.boxes.push(...trB.boxes);
      bestTarget.boxes.sort((a, b) => a.t - b.t);
      bestTarget.lastDetectedTime = bestTarget.boxes[bestTarget.boxes.length - 1].t;
    } else {
      merged.push(trB);
    }
  }

  // Linearly interpolate short internal gaps (1..3 missed frames) using actual effective stepSec
  const stepSec = 1 / Math.max(0.25, effectiveFps);
  const maxInterpGapSec = Math.max(1.2, stepSec * 3.5);
  for (const tr of merged) {
    const filled: TrackedBoxSample[] = [];
    for (let i = 0; i < tr.boxes.length; i += 1) {
      const curr = tr.boxes[i];
      if (i > 0) {
        const prev = tr.boxes[i - 1];
        const gap = curr.t - prev.t;
        if (gap > stepSec * 1.45 && gap <= maxInterpGapSec) {
          const steps = Math.min(4, Math.max(2, Math.round(gap / stepSec)));
          for (let k = 1; k < steps; k += 1) {
            const alpha = k / steps;
            filled.push({
              t: prev.t + gap * alpha,
              x1: prev.x1 + (curr.x1 - prev.x1) * alpha,
              y1: prev.y1 + (curr.y1 - prev.y1) * alpha,
              x2: prev.x2 + (curr.x2 - prev.x2) * alpha,
              y2: prev.y2 + (curr.y2 - prev.y2) * alpha,
              conf: prev.conf + (curr.conf - prev.conf) * alpha,
              interpolated: true,
            });
          }
        }
      }
      filled.push(curr);
    }
    tr.boxes = filled;
  }

  return merged;
}

interface InternalTrack {
  id: number;
  boxes: TrackedBoxSample[];
  lastDetectedTime: number;
  vx: number;
  vy: number;
}

/**
 * Confidence-enhanced two-stage swimmer association inspired by ByteTrack (PMC13625447).
 */
function buildSwimmerTracks(
  frameTimes: number[],
  frameDetections: YoloRawDetection[][],
  durationSec: number,
  effectiveFps: number
): { tracks: SwimmerTrack[]; firstBlockTimeSec: number | null } {
  let nextId = 1;
  let firstBlockTimeSec: number | null = null;
  const activeTracks: InternalTrack[] = [];
  const allTracks: InternalTrack[] = [];
  const stepSec = 1 / Math.max(0.25, effectiveFps);
  const maxTrackGapSec = Math.max(MAX_TRACK_GAP_SEC, stepSec * 3.2);

  for (let fi = 0; fi < frameTimes.length; fi += 1) {
    const t = frameTimes[fi];
    const rawDets = frameDetections[fi] || [];

    // Separate upright standing starters on the starting block (t < 3.0s) from in-water swimmers
    const dets: YoloRawDetection[] = [];
    for (const d of rawDets) {
      if (isUprightStarterOnBlock(d)) {
        if (t < 3.0 && d.conf >= LOW_CONF_THRESHOLD && firstBlockTimeSec === null) {
          firstBlockTimeSec = t;
        }
        continue;
      }
      dets.push(d);
    }

    const highDets = dets.filter((d) => d.conf >= HIGH_CONF_THRESHOLD);
    const lowDets = dets.filter((d) => d.conf < HIGH_CONF_THRESHOLD && d.conf >= LOW_CONF_THRESHOLD);

    const unmatchedTracks = new Set(
      activeTracks.filter((tr) => t - tr.lastDetectedTime <= maxTrackGapSec).map((tr) => tr.id)
    );
    const usedHigh = new Set<number>();

    const associate = (pool: YoloRawDetection[], usedSet: Set<number>, maxCenterDist: number, minIou: number) => {
      const pairs: { track: InternalTrack; detIdx: number; cost: number }[] = [];
      for (const tr of activeTracks) {
        if (!unmatchedTracks.has(tr.id)) continue;
        const last = tr.boxes[tr.boxes.length - 1];
        const dt = Math.max(0.01, t - last.t);
        // Damp velocity extrapolation so panning cameras don't overshoot across splash gaps
        const effDt = Math.min(dt, 0.30);
        const predCx = (last.x1 + last.x2) / 2 + tr.vx * effDt;
        const predCy = (last.y1 + last.y2) / 2 + tr.vy * effDt;
        const areaA = Math.max(1e-6, (last.x2 - last.x1) * (last.y2 - last.y1));
        const predBox: YoloRawDetection = {
          x1: last.x1 + tr.vx * effDt,
          y1: last.y1 + tr.vy * effDt,
          x2: last.x2 + tr.vx * effDt,
          y2: last.y2 + tr.vy * effDt,
          conf: last.conf,
        };

        for (let di = 0; di < pool.length; di += 1) {
          if (usedSet.has(di)) continue;
          const d = pool[di];
          const areaB = Math.max(1e-6, (d.x2 - d.x1) * (d.y2 - d.y1));
          if (Math.max(areaA, areaB) / Math.min(areaA, areaB) > 3.2) continue;

          const iou = computeIoU(predBox, d);
          const dCx = (d.x1 + d.x2) / 2;
          const dCy = (d.y1 + d.y2) / 2;
          const dist = Math.hypot(dCx - predCx, dCy - predCy);
          if (iou >= minIou || dist <= maxCenterDist) {
            pairs.push({ track: tr, detIdx: di, cost: dist - iou * 0.25 });
          }
        }
      }

      pairs.sort((a, b) => a.cost - b.cost);
      for (const p of pairs) {
        if (!unmatchedTracks.has(p.track.id) || usedSet.has(p.detIdx)) continue;
        const d = pool[p.detIdx];
        const prev = p.track.boxes[p.track.boxes.length - 1];
        const dt = Math.max(0.05, t - prev.t);
        const newVx = ((d.x1 + d.x2) / 2 - (prev.x1 + prev.x2) / 2) / dt;
        const newVy = ((d.y1 + d.y2) / 2 - (prev.y1 + prev.y2) / 2) / dt;
        p.track.vx = 0.5 * p.track.vx + 0.5 * Math.max(-0.6, Math.min(0.6, newVx));
        p.track.vy = 0.5 * p.track.vy + 0.5 * Math.max(-0.3, Math.min(0.3, newVy));
        p.track.boxes.push({ t, x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, conf: d.conf });
        p.track.lastDetectedTime = t;
        unmatchedTracks.delete(p.track.id);
        usedSet.add(p.detIdx);
      }
    };

    // Stage 1: High-confidence detections
    associate(highDets, usedHigh, 0.28, 0.06);
    // Stage 2: Low-confidence splash-occluded recovery
    const usedLow = new Set<number>();
    associate(lowDets, usedLow, 0.22, 0.06);

    // Spawn new tracks for unmatched high-confidence detections
    for (let di = 0; di < highDets.length; di += 1) {
      if (usedHigh.has(di)) continue;
      const d = highDets[di];
      const newTrack: InternalTrack = {
        id: nextId++,
        boxes: [{ t, x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, conf: d.conf }],
        lastDetectedTime: t,
        vx: 0,
        vy: 0,
      };
      activeTracks.push(newTrack);
      allTracks.push(newTrack);
    }
  }

  const stitched = stitchTrackFragments(allTracks, effectiveFps, maxTrackGapSec);
  const sampledCount = frameTimes.length;
  const maxAreaAcrossAll = stitched.reduce((maxA, tr) => {
    const realBoxes = tr.boxes.filter((b) => !b.interpolated);
    const area =
      realBoxes.reduce((s, b) => s + (b.x2 - b.x1) * (b.y2 - b.y1), 0) /
      Math.max(1, realBoxes.length);
    return Math.max(maxA, area);
  }, 0.001);

  const minDetForPrimary = Math.max(4, Math.floor(sampledCount * 0.12));
  const hasLongTrack = stitched.some(
    (tr) => tr.boxes.filter((b) => !b.interpolated).length >= minDetForPrimary
  );
  const minRequiredDet = hasLongTrack ? minDetForPrimary : 2;

  const scored: SwimmerTrack[] = stitched
    .filter((tr) => tr.boxes.filter((b) => !b.interpolated).length >= minRequiredDet)
    .map((tr) => {
      const realBoxes = tr.boxes.filter((b) => !b.interpolated);
      const detectedCount = realBoxes.length;
      const firstT = realBoxes[0].t;
      const lastT = realBoxes[realBoxes.length - 1].t;
      const winStart = Math.max(0, firstT - 0.5);
      const winEnd = Math.min(durationSec, lastT + 0.5);
      const activeWindowFrames = Math.max(
        detectedCount,
        frameTimes.filter((ft) => ft >= winStart && ft <= winEnd).length
      );
      const trackingRatePct = Math.min(100, (detectedCount / Math.max(1, activeWindowFrames)) * 100);
      const trackingLossSec = Math.max(0, (lastT - firstT) * (1 - trackingRatePct / 100));
      const meanConfidencePct =
        (realBoxes.reduce((s, b) => s + b.conf, 0) / Math.max(1, detectedCount)) * 100;
      const meanArea =
        realBoxes.reduce((s, b) => s + (b.x2 - b.x1) * (b.y2 - b.y1), 0) /
        Math.max(1, detectedCount);

      const globalCoverage = detectedCount / Math.max(1, sampledCount);
      const spanCoverage = Math.min(1, (lastT - firstT) / Math.max(1, durationSec * 0.65));
      const score =
        globalCoverage * 0.40
        + spanCoverage * 0.20
        + (trackingRatePct / 100) * 0.15
        + (meanConfidencePct / 100) * 0.10
        + Math.min(1, meanArea / maxAreaAcrossAll) * 0.15;

      return {
        id: tr.id,
        boxes: tr.boxes,
        detectedCount,
        sampledCount: activeWindowFrames,
        trackingRatePct,
        trackingLossSec,
        meanConfidencePct,
        meanArea,
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  return { tracks: scored, firstBlockTimeSec };
}

function seekVideoTo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("無法讀取影片影格，請確認影片格式是否為 H.264 MP4/MOV。"));
    };
    const cleanup = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = Math.max(0, timeSec);
  });
}

function waitForVideoMetadata(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 1 && video.duration > 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("無法載入影片資訊，請重新上傳影片。"));
    };
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("loadedmetadata", onLoaded, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

/**
 * Stage-1 PMC13625447 Automated YOLOv11n-Swim ONNX Inference & Multi-Object Tracking in Browser.
 */
export async function detectVideoSwimmers(options: YoloDetectOptions): Promise<YoloDetectionResult> {
  const { videoUrl, sampleFps = 3, maxFrames = 60, onProgress, signal } = options;

  onProgress?.(0, 1, "載入 YOLOv11n-Swim ONNX 模型中...");
  const session = await getYoloSession();
  const inputName = session.inputNames[0];

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.src = videoUrl;

  await waitForVideoMetadata(video);
  const origW = video.videoWidth || 1280;
  const origH = video.videoHeight || 720;
  const fullDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
  const startSec = Math.max(0, Math.min(fullDuration - 0.1, options.startSec ?? 0));
  const endSec = Math.max(startSec + 0.2, Math.min(fullDuration, options.endSec ?? fullDuration));
  const spanSec = endSec - startSec;

  const targetCount = Math.min(maxFrames, Math.max(8, Math.round(spanSec * sampleFps)));
  const stepSec = spanSec / Math.max(1, targetCount - 1);
  const frameTimes = Array.from({ length: targetCount }, (_, i) => startSec + i * stepSec);

  const canvas = document.createElement("canvas");
  canvas.width = MODEL_INPUT_SIZE;
  canvas.height = MODEL_INPUT_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("瀏覽器不支援 Canvas 2D 影像前處理。");
  }

  const panW = 140;
  const panH = 24;
  const panCanvas = document.createElement("canvas");
  panCanvas.width = panW;
  panCanvas.height = panH;
  const panCtx = panCanvas.getContext("2d", { willReadFrequently: true });

  const scale = Math.min(MODEL_INPUT_SIZE / origW, MODEL_INPUT_SIZE / origH);
  const newW = Math.round(origW * scale);
  const newH = Math.round(origH * scale);
  const padX = Math.floor((MODEL_INPUT_SIZE - newW) / 2);
  const padY = Math.floor((MODEL_INPUT_SIZE - newH) / 2);
  const floatBuffer = new Float32Array(3 * MODEL_INPUT_SIZE * MODEL_INPUT_SIZE);
  const planeSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;

  const frameDetections: YoloRawDetection[][] = [];
  const cameraPan: CameraPanSample[] = [];
  let prevStrip: Float32Array | null = null;

  try {
    for (let i = 0; i < frameTimes.length; i += 1) {
      if (signal?.aborted) {
        throw new Error("YOLOv11 偵測已取消。");
      }

      const t = frameTimes[i];
      await seekVideoTo(video, t);

      // Background camera-pan estimation on mid-horizontal band (avoid static corner scoreboards)
      if (panCtx) {
        panCtx.drawImage(
          video,
          origW * 0.15,
          origH * 0.14,
          origW * 0.70,
          Math.max(20, origH * 0.12),
          0,
          0,
          panW,
          panH
        );
        const stripData = panCtx.getImageData(0, 0, panW, panH).data;
        const currStrip = new Float32Array(panW * panH);
        for (let p = 0; p < panW * panH; p += 1) {
          currStrip[p] = stripData[p * 4] * 0.299 + stripData[p * 4 + 1] * 0.587 + stripData[p * 4 + 2] * 0.114;
        }
        const deltaCamX = estimateHorizontalPan(prevStrip, currStrip, panW, panH);
        cameraPan.push({ t, deltaCamX });
        prevStrip = currStrip;
      }

      // Letterbox draw to 640x640
      ctx.fillStyle = "rgb(114, 114, 114)";
      ctx.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
      ctx.drawImage(video, padX, padY, newW, newH);
      const imageData = ctx.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;

      // HWC RGBA -> CHW RGB [0, 1]
      for (let p = 0; p < planeSize; p += 1) {
        const idx = p * 4;
        floatBuffer[p] = imageData[idx] / 255.0;
        floatBuffer[planeSize + p] = imageData[idx + 1] / 255.0;
        floatBuffer[2 * planeSize + p] = imageData[idx + 2] / 255.0;
      }

      const inputTensor = new ort.Tensor("float32", floatBuffer, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]);
      const outputs = await session.run({ [inputName]: inputTensor });
      const outputTensor = outputs[session.outputNames[0]];
      const detections = decodeYoloOutput(
        outputTensor.data as Float32Array,
        outputTensor.dims,
        scale,
        padX,
        padY,
        origW,
        origH
      );
      frameDetections.push(detections);
      onProgress?.(i + 1, frameTimes.length, `YOLOv11n-Swim 偵測追蹤中 (${i + 1}/${frameTimes.length})`);
    }
  } finally {
    video.src = "";
    video.load();
  }

  const effectiveFps = (frameTimes.length - 1) / Math.max(0.1, spanSec);
  const { tracks, firstBlockTimeSec } = buildSwimmerTracks(frameTimes, frameDetections, spanSec, effectiveFps);

  return {
    detectorModel: YOLO11_MODEL_LABEL,
    durationSec: spanSec,
    clipDurationSec: spanSec,
    firstBlockTimeSec,
    sampleFps: effectiveFps,
    sampledFrames: frameTimes.length,
    tracks,
    cameraPan,
  };
}
