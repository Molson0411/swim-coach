import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  Crosshair,
  RefreshCw,
  RotateCcw,
  Users,
} from 'lucide-react';
import {
  computeYoloKinematicProfile,
  formatTimeMMSS,
  getPhaseLabelZh,
  type CalibrationMode,
  type CameraPanSample,
  type KinematicSummary,
  type Point2D,
  type SwimmerTrack,
  type TrackedBoxSample,
} from '../../utils/kinematics';
import { detectVideoSwimmers } from '../services/yolo11Detector';
import { cn } from '../lib/utils';

const CORNER_LABELS = ['P1 左上起點', 'P2 右上終點', 'P3 右下終點', 'P4 左下起點'];

interface KinematicProfilerPanelProps {
  videoUrl: string;
  onProfileChange: (profile: KinematicSummary | null) => void;
  onDetectingChange?: (isDetecting: boolean) => void;
  onReplaceVideo?: () => void;
  isUploading?: boolean;
  uploadProgress?: number;
  uploadComplete?: boolean;
  compressionSummary?: string | null;
}

function findBoxAtTime(boxes: TrackedBoxSample[], t: number, maxDeltaSec = 0.6): TrackedBoxSample | null {
  if (boxes.length === 0) return null;
  let best = boxes[0];
  let bestDiff = Math.abs(boxes[0].t - t);
  for (let i = 1; i < boxes.length; i += 1) {
    const diff = Math.abs(boxes[i].t - t);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = boxes[i];
    }
  }
  return bestDiff <= maxDeltaSec ? best : null;
}

export function KinematicProfilerPanel({
  videoUrl,
  onProfileChange,
  onDetectingChange,
  onReplaceVideo,
  isUploading = false,
  uploadProgress = 0,
  uploadComplete = false,
  compressionSummary = null,
}: KinematicProfilerPanelProps) {
  const [isDetecting, setIsDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [progressStage, setProgressStage] = useState('準備載入 YOLOv11n-Swim ONNX 模型...');
  const [progressPct, setProgressPct] = useState(0);
  const [detectorModel, setDetectorModel] = useState('YOLOv11n-Swim (Splash-Augmented ONNX)');
  const [tracks, setTracks] = useState<SwimmerTrack[]>([]);
  const [cameraPan, setCameraPan] = useState<CameraPanSample[]>([]);
  const [clipDurationSec, setClipDurationSec] = useState<number | undefined>(undefined);
  const [firstBlockTimeSec, setFirstBlockTimeSec] = useState<number | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<number | null>(null);

  const [calibrationMode, setCalibrationMode] = useState<CalibrationMode>('auto_camera_compensated');
  const [calibratedLengthM, setCalibratedLengthM] = useState('25');
  const [calibratedWidthM, setCalibratedWidthM] = useState('2.5');
  const [emaGamma, setEmaGamma] = useState(0.4);
  const [poolCorners, setPoolCorners] = useState<Point2D[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  const playerRef = useRef<HTMLVideoElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const selectedTrack = useMemo(
    () => tracks.find((tr) => tr.id === selectedTrackId) || tracks[0] || null,
    [tracks, selectedTrackId]
  );

  const runDetection = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsDetecting(true);
    setDetectError(null);
    setProgressPct(0);
    setProgressStage('載入 YOLOv11n-Swim ONNX 模型中...');
    setTracks([]);
    setSelectedTrackId(null);
    onDetectingChange?.(true);

    try {
      const result = await detectVideoSwimmers({
        videoUrl,
        sampleFps: 3.5,
        maxFrames: 56,
        signal: controller.signal,
        onProgress: (completed, total, stage) => {
          setProgressStage(stage);
          setProgressPct(total > 0 ? Math.round((completed / total) * 100) : 0);
        },
      });

      if (controller.signal.aborted) return;

      setDetectorModel(result.detectorModel);
      setTracks(result.tracks);
      setCameraPan(result.cameraPan);
      setClipDurationSec(result.clipDurationSec);
      setFirstBlockTimeSec(result.firstBlockTimeSec);
      if (result.tracks.length > 0) {
        setSelectedTrackId(result.tracks[0].id);
        setCurrentTimeSec(result.tracks[0].boxes[0]?.t || 0);
        if (playerRef.current && result.tracks[0].boxes[0]) {
          playerRef.current.currentTime = result.tracks[0].boxes[0].t;
        }
      } else {
        setDetectError('未偵測到連續游泳目標，請確認影片清晰度與泳者是否完整入鏡。');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('[YOLOv11n-Swim] Detection failed:', error);
      setDetectError(error instanceof Error ? error.message : 'YOLOv11 偵測失敗，請重試。');
    } finally {
      if (!controller.signal.aborted) {
        setIsDetecting(false);
        onDetectingChange?.(false);
      }
    }
  }, [videoUrl, onDetectingChange]);

  useEffect(() => {
    setPoolCorners([]);
    void runDetection();
    return () => {
      abortRef.current?.abort();
      onDetectingChange?.(false);
    };
  }, [videoUrl, runDetection, onDetectingChange]);

  const profile = useMemo<KinematicSummary | null>(() => {
    if (!selectedTrack) return null;
    const lengthNum = Number.parseFloat(calibratedLengthM);
    const widthNum = Number.parseFloat(calibratedWidthM);
    return computeYoloKinematicProfile({
      track: selectedTrack,
      cameraPan,
      calibrationMode,
      poolCorners: poolCorners.length === 4 ? poolCorners : undefined,
      calibratedLengthM: Number.isFinite(lengthNum) && lengthNum > 0 ? lengthNum : 25,
      calibratedWidthM: Number.isFinite(widthNum) && widthNum > 0 ? widthNum : 2.5,
      emaGamma,
      detectorModel,
      clipDurationSec,
      firstBlockTimeSec,
    });
  }, [selectedTrack, cameraPan, calibrationMode, poolCorners, calibratedLengthM, calibratedWidthM, emaGamma, detectorModel, clipDurationSec, firstBlockTimeSec]);

  useEffect(() => {
    onProfileChange(profile);
  }, [profile, onProfileChange]);

  const handleOverlayClick = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const pt: Point2D = {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };

    if (calibrationMode === 'homography' && poolCorners.length < 4) {
      setPoolCorners((prev) => [...prev, pt]);
      return;
    }

    // Otherwise check if user clicked on another swimmer's bounding box to switch target
    for (const tr of tracks) {
      const box = findBoxAtTime(tr.boxes, currentTimeSec, 0.5);
      if (!box) continue;
      if (pt.x >= box.x1 && pt.x <= box.x2 && pt.y >= box.y1 && pt.y <= box.y2) {
        setSelectedTrackId(tr.id);
        return;
      }
    }
  };

  const activeBox = useMemo(
    () => (selectedTrack ? findBoxAtTime(selectedTrack.boxes, currentTimeSec, 0.7) : null),
    [selectedTrack, currentTimeSec]
  );

  const trajectoryPoints = useMemo(() => {
    if (!selectedTrack) return '';
    return selectedTrack.boxes
      .filter((b) => b.t <= currentTimeSec + 0.25)
      .map((b) => `${(((b.x1 + b.x2) / 2) * 100).toFixed(2)},${(((b.y1 + b.y2) / 2) * 100).toFixed(2)}`)
      .join(' ');
  }, [selectedTrack, currentTimeSec]);

  const cornersPolygonPoints = poolCorners
    .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
    .join(' ');

  return (
    <div className="rounded-[2rem] border border-accent/30 bg-white p-5 sm:p-6 shadow-md space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-2xl bg-ink text-accent flex items-center justify-center shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-accent">
              PMC13625447 Stage 1 & 2 · YOLOv11n-Swim ONNX
            </p>
            <h3 className="text-sm sm:text-base font-bold text-ink">
              自動目標偵測追蹤與量化運動學分析
            </h3>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onReplaceVideo && (
            <button
              type="button"
              onClick={onReplaceVideo}
              className="inline-flex items-center gap-1.5 rounded-full border border-ink/15 bg-paper px-3.5 py-1.5 text-[11px] font-bold text-ink hover:border-accent hover:text-accent transition-colors"
            >
              更換影片
            </button>
          )}
          <button
            type="button"
            onClick={() => void runDetection()}
            disabled={isDetecting}
            className="inline-flex items-center gap-1.5 rounded-full border border-ink/15 px-3.5 py-1.5 text-[11px] font-bold text-ink hover:border-accent hover:text-accent transition-colors disabled:opacity-40"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', isDetecting && 'animate-spin')} />
            {isDetecting ? '偵測中...' : '重新偵測'}
          </button>
        </div>
      </div>

      {isDetecting && (
        <div className="rounded-2xl border border-accent/25 bg-accent/5 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-ink">
            <span>{progressStage}</span>
            <span className="font-mono text-accent">{progressPct}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-ink/10">
            <div
              className="h-full rounded-full bg-accent transition-all duration-150"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p className="text-[11px] text-ink/55">
            正在於瀏覽器本地端執行 Splash-Augmented YOLOv11 ONNX 推論（無需上傳外部 GPU 伺服器）
          </p>
        </div>
      )}

      {detectError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-bold text-red-700">
          {detectError}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
        <label className="space-y-1 col-span-2 sm:col-span-2">
          <span className="text-[10px] font-bold tracking-widest text-ink/50">分析涵蓋泳程距離 (m)</span>
          <div className="flex gap-1.5">
            {['15', '25', '50', '100'].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setCalibratedLengthM(val)}
                className={cn(
                  'rounded-xl px-3 py-2 text-xs font-bold transition-all',
                  calibratedLengthM === val
                    ? 'bg-ink text-white'
                    : 'bg-paper text-ink/60 hover:text-ink'
                )}
              >
                {val}m
              </button>
            ))}
            <input
              type="number"
              min="5"
              step="1"
              value={calibratedLengthM}
              onChange={(e) => setCalibratedLengthM(e.target.value)}
              className="w-20 rounded-xl border border-ink/15 bg-paper/60 px-2.5 py-2 text-xs font-bold text-ink"
            />
          </div>
        </label>
        <label className="space-y-1">
          <span className="text-[10px] font-bold tracking-widest text-ink/50">EMA 平滑係數 γ</span>
          <input
            type="number"
            min="0.1"
            max="1"
            step="0.1"
            value={emaGamma}
            onChange={(e) => {
              const val = Number.parseFloat(e.target.value);
              if (Number.isFinite(val)) setEmaGamma(Math.min(1, Math.max(0.1, val)));
            }}
            className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-xs font-bold text-ink"
          />
        </label>
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center justify-center gap-1 rounded-xl border border-ink/15 px-3 py-2 text-[11px] font-bold text-ink/70 hover:text-ink"
        >
          <span>空間校正設定</span>
          {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {showAdvanced && (
        <div className="rounded-2xl bg-paper/70 p-4 space-y-3 border border-ink/10">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setCalibrationMode('auto_camera_compensated');
                setPoolCorners([]);
              }}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-xs font-bold',
                calibrationMode === 'auto_camera_compensated' ? 'bg-ink text-white' : 'bg-white text-ink/60'
              )}
            >
              自動鏡頭補償 (預設推薦)
            </button>
            <button
              type="button"
              onClick={() => {
                setCalibrationMode('homography');
                setPoolCorners([]);
              }}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-xs font-bold',
                calibrationMode === 'homography' ? 'bg-ink text-white' : 'bg-white text-ink/60'
              )}
            >
              4 點 Homography 透視標定 (固定鏡頭)
            </button>
          </div>
          {calibrationMode === 'homography' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink/70">
              <span className="inline-flex items-center gap-1.5 font-bold">
                <Crosshair className="w-3.5 h-3.5 text-accent" />
                {poolCorners.length < 4
                  ? `請在下方畫面點選：${CORNER_LABELS[poolCorners.length]}（${poolCorners.length}/4）`
                  : '已完成 4 點泳池平面 Homography 校正！'}
              </span>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1">
                  <span>道寬(m)</span>
                  <input
                    type="number"
                    min="0.5"
                    step="0.1"
                    value={calibratedWidthM}
                    onChange={(e) => setCalibratedWidthM(e.target.value)}
                    className="w-16 rounded-lg border border-ink/15 bg-white px-2 py-1 text-xs font-bold"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setPoolCorners([])}
                  className="inline-flex items-center gap-1 rounded-full border border-ink/15 bg-white px-2.5 py-1 text-[11px] font-bold hover:text-red-500"
                >
                  <RotateCcw className="w-3 h-3" />
                  重設
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="relative aspect-video rounded-2xl overflow-hidden bg-black border border-ink/15">
        <video
          ref={playerRef}
          src={videoUrl}
          controls
          preload="metadata"
          onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
          onSeeked={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
          onLoadedData={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
          className="w-full h-full object-contain"
        />
        {isUploading && (
          <div className="pointer-events-none absolute top-4 left-4 right-4 max-w-xs rounded-2xl bg-white/90 p-3 shadow-lg backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-widest text-[#2D3047]">
              <span>Uploading</span>
              <span>{uploadProgress}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-[#93B7BE] transition-all duration-200"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        )}
        {!isUploading && uploadComplete && (
          <div className="pointer-events-none absolute top-4 left-4 flex flex-wrap items-center gap-2">
            <div className="rounded-full bg-[#2D3047]/90 px-4 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white shadow-lg">
              Upload Complete
            </div>
            {compressionSummary && (
              <div className="rounded-full bg-emerald-600/90 px-3.5 py-1.5 text-[10px] font-bold tracking-wide text-white shadow-lg">
                {compressionSummary}
              </div>
            )}
          </div>
        )}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          onClick={handleOverlayClick}
          className={cn(
            'absolute inset-x-0 top-0 bottom-12 w-full h-[calc(100%-3rem)]',
            calibrationMode === 'homography' && poolCorners.length < 4 ? 'cursor-crosshair' : 'cursor-pointer'
          )}
        >
          {calibrationMode === 'homography' && poolCorners.length >= 2 && (
            <polygon
              points={cornersPolygonPoints}
              fill="rgba(48, 188, 237, 0.14)"
              stroke="#30BCED"
              strokeWidth="0.5"
            />
          )}
          {calibrationMode === 'homography' && poolCorners.map((p, idx) => (
            <g key={`corner-${idx}`}>
              <circle cx={p.x * 100} cy={p.y * 100} r="1.4" fill="#30BCED" stroke="#fff" strokeWidth="0.4" />
              <text x={p.x * 100 + 1.8} y={p.y * 100 + 1} fill="#fff" fontSize="3" fontWeight="bold">
                P{idx + 1}
              </text>
            </g>
          ))}

          {/* Trajectory trail */}
          {trajectoryPoints && (
            <polyline
              points={trajectoryPoints}
              fill="none"
              stroke="#30BCED"
              strokeWidth="0.6"
              strokeOpacity="0.85"
            />
          )}

          {/* Non-selected candidate tracks */}
          {tracks
            .filter((tr) => tr.id !== selectedTrack?.id)
            .map((tr) => {
              const box = findBoxAtTime(tr.boxes, currentTimeSec, 0.5);
              if (!box) return null;
              return (
                <g key={`cand-${tr.id}`}>
                  <rect
                    x={box.x1 * 100}
                    y={box.y1 * 100}
                    width={(box.x2 - box.x1) * 100}
                    height={(box.y2 - box.y1) * 100}
                    fill="transparent"
                    stroke="rgba(255,255,255,0.65)"
                    strokeDasharray="1.5 1.2"
                    strokeWidth="0.4"
                  />
                  <text
                    x={box.x1 * 100}
                    y={Math.max(3, box.y1 * 100 - 0.8)}
                    fill="rgba(255,255,255,0.85)"
                    fontSize="2.5"
                    fontWeight="bold"
                  >
                    #{tr.id} ({Math.round(box.conf * 100)}%)
                  </text>
                </g>
              );
            })}

          {/* Locked target swimmer bounding box */}
          {activeBox && selectedTrack && (
            <g>
              <rect
                x={activeBox.x1 * 100}
                y={activeBox.y1 * 100}
                width={(activeBox.x2 - activeBox.x1) * 100}
                height={(activeBox.y2 - activeBox.y1) * 100}
                fill="rgba(48, 188, 237, 0.14)"
                stroke="#30BCED"
                strokeWidth="0.7"
              />
              <circle
                cx={((activeBox.x1 + activeBox.x2) / 2) * 100}
                cy={((activeBox.y1 + activeBox.y2) / 2) * 100}
                r="0.9"
                fill="#30BCED"
              />
              <text
                x={activeBox.x1 * 100}
                y={Math.max(3.5, activeBox.y1 * 100 - 1.0)}
                fill="#30BCED"
                fontSize="3"
                fontWeight="bold"
              >
                TARGET #{selectedTrack.id} · {Math.round(activeBox.conf * 100)}%
              </text>
            </g>
          )}
        </svg>
      </div>

      {tracks.length > 0 && (
        <div className="space-y-2">
          <p className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-ink/50">
            <Users className="w-3.5 h-3.5 text-accent" />
            偵測到的泳者軌跡（可點擊畫面框或下方按鈕切換目標）
          </p>
          <div className="flex flex-wrap gap-2">
            {tracks.map((tr, idx) => (
              <button
                key={tr.id}
                type="button"
                onClick={() => setSelectedTrackId(tr.id)}
                className={cn(
                  'rounded-full px-3.5 py-1.5 text-[11px] font-bold transition-all border',
                  selectedTrack?.id === tr.id
                    ? 'bg-ink text-white border-ink'
                    : 'bg-paper text-ink/70 border-ink/10 hover:border-accent'
                )}
              >
                目標 #{tr.id}{idx === 0 ? ' (主目標)' : ''} · 追蹤率 {Math.round(tr.trackingRatePct)}% · 信心 {Math.round(tr.meanConfidencePct)}%
              </button>
            ))}
          </div>
        </div>
      )}

      {profile && (
        <div className="space-y-3 pt-2 border-t border-ink/10">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">YOLOv11 追蹤率</p>
              <p className="text-base font-bold text-ink">{profile.trackingRatePct ?? 0}%</p>
            </div>
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">平均偵測信心</p>
              <p className="text-base font-bold text-ink">{profile.meanConfidencePct ?? 0}%</p>
            </div>
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">Peak V̄ 峰值速度</p>
              <p className="text-base font-bold text-ink">{profile.peakVelocityMps} m/s</p>
            </div>
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">Mean V̄ 平滑均速</p>
              <p className="text-base font-bold text-ink">{profile.meanVelocityMps} m/s</p>
            </div>
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">速度衰減 ΔV</p>
              <p className="text-base font-bold text-ink">{profile.velocityAttenuationMps} m/s</p>
            </div>
            <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
              <p className="text-[10px] font-bold text-ink/50">量化划頻 / eDPS</p>
              <p className="text-sm sm:text-base font-bold text-ink">
                {profile.estimatedStrokeRateSpm ? `${profile.estimatedStrokeRateSpm} 划/分` : '--'}
                {profile.estimatedDpsM ? ` · ${profile.estimatedDpsM}m` : ''}
              </p>
            </div>
          </div>

          {profile.segments && profile.segments.length > 0 && (
            <div className="text-[11px] text-ink/60 flex flex-wrap gap-2">
              {profile.segments.map((seg) => (
                <span key={seg.label} className="rounded-full bg-paper px-3 py-1 font-mono">
                  {seg.label} [{formatTimeMMSS(seg.startTimeSec)}]-[{formatTimeMMSS(seg.endTimeSec)}] {getPhaseLabelZh(seg.phase)} {seg.meanVelocityMps} m/s
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
