import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Compass, Crosshair, RotateCcw, Trash2 } from 'lucide-react';
import {
  computeKinematicProfile,
  formatTimeMMSS,
  type CalibrationMode,
  type KinematicSummary,
  type KinematicWaypoint,
  type Point2D,
  type SwimPhaseLabel,
} from '../../utils/kinematics';
import { cn } from '../lib/utils';

const PHASE_LABELS: Record<SwimPhaseLabel, string> = {
  start: '出發破水 (Start)',
  swimming: '穩態巡航 (Swimming)',
  turn: '轉身過渡 (Turn)',
};

const CORNER_LABELS = ['P1 左上起點', 'P2 右上終點', 'P3 右下終點', 'P4 左下起點'];

interface KinematicProfilerPanelProps {
  videoUrl: string;
  onProfileChange: (profile: KinematicSummary | null) => void;
}

export function KinematicProfilerPanel({
  videoUrl,
  onProfileChange,
}: KinematicProfilerPanelProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [calibrationMode, setCalibrationMode] = useState<CalibrationMode>('homography');
  const [calibratedLengthM, setCalibratedLengthM] = useState('25');
  const [calibratedWidthM, setCalibratedWidthM] = useState('2.5');
  const [emaGamma, setEmaGamma] = useState(0.4);
  const [poolCorners, setPoolCorners] = useState<Point2D[]>([]);
  const [waypoints, setWaypoints] = useState<KinematicWaypoint[]>([]);
  const [activePhase, setActivePhase] = useState<SwimPhaseLabel>('swimming');
  const [manualDistanceInput, setManualDistanceInput] = useState('0');
  const [strokeCountInput, setStrokeCountInput] = useState('');
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isMarkingSwimmer, setIsMarkingSwimmer] = useState(false);

  const playerRef = useRef<HTMLVideoElement>(null);

  const profile = useMemo<KinematicSummary | null>(() => {
    const lengthNum = Number.parseFloat(calibratedLengthM);
    const widthNum = Number.parseFloat(calibratedWidthM);
    return computeKinematicProfile({
      waypoints,
      calibrationMode,
      poolCorners: poolCorners.length === 4 ? poolCorners : undefined,
      calibratedLengthM: Number.isFinite(lengthNum) && lengthNum > 0 ? lengthNum : 25,
      calibratedWidthM: Number.isFinite(widthNum) && widthNum > 0 ? widthNum : 2.5,
      emaGamma,
    });
  }, [waypoints, calibrationMode, poolCorners, calibratedLengthM, calibratedWidthM, emaGamma]);

  useEffect(() => {
    onProfileChange(profile);
  }, [profile, onProfileChange]);

  useEffect(() => {
    setPoolCorners([]);
    setWaypoints([]);
    setIsMarkingSwimmer(false);
    setCurrentTimeSec(0);
    setManualDistanceInput('0');
    setStrokeCountInput('');
  }, [videoUrl]);

  const handleOverlayClick = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const pt: Point2D = {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };

    if (calibrationMode === 'homography' && !isMarkingSwimmer && poolCorners.length < 4) {
      const next = [...poolCorners, pt];
      setPoolCorners(next);
      if (next.length === 4) {
        setIsMarkingSwimmer(true);
      }
      return;
    }

    if (calibrationMode === 'homography' && poolCorners.length === 4) {
      const ts = playerRef.current?.currentTime ?? currentTimeSec;
      const strokeVal = Number.parseFloat(strokeCountInput);
      setWaypoints((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${prev.length}`,
          timestampSec: ts,
          imagePoint: pt,
          phase: activePhase,
          strokeCount: Number.isFinite(strokeVal) && strokeVal > 0 ? strokeVal : undefined,
        },
      ]);
      setStrokeCountInput('');
    }
  };

  const handleAddDistanceWaypoint = () => {
    const dist = Number.parseFloat(manualDistanceInput);
    if (!Number.isFinite(dist) || dist < 0) return;
    const ts = playerRef.current?.currentTime ?? currentTimeSec;
    const strokeVal = Number.parseFloat(strokeCountInput);

    setWaypoints((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${prev.length}`,
        timestampSec: ts,
        manualDistanceM: dist,
        phase: activePhase,
        strokeCount: Number.isFinite(strokeVal) && strokeVal > 0 ? strokeVal : undefined,
      },
    ]);
    setManualDistanceInput(String(dist + 5));
    setStrokeCountInput('');
  };

  const handleResetCalibration = () => {
    setPoolCorners([]);
    setWaypoints([]);
    setIsMarkingSwimmer(false);
    setManualDistanceInput('0');
    setStrokeCountInput('');
  };

  const handleRemoveWaypoint = (id: string) => {
    setWaypoints((prev) => prev.filter((wp) => wp.id !== id));
  };

  const cornersPolygonPoints = poolCorners
    .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
    .join(' ');

  return (
    <div className="rounded-[2rem] border border-accent/25 bg-white p-5 sm:p-6 shadow-sm space-y-4">
      <button
        type="button"
        onClick={() => setIsExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-2xl bg-accent/10 text-accent flex items-center justify-center shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-accent">
              PMC13625447 · Optional Calibration
            </p>
            <h3 className="text-sm sm:text-base font-bold text-ink">
              2D 泳池空間標定與運動學測速（Homography 選填）
            </h3>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {profile && (
            <span className="hidden sm:inline-flex rounded-full bg-accent/10 px-3 py-1 text-[10px] font-bold text-accent">
              已標定 {profile.samples.length} 點
            </span>
          )}
          {isExpanded ? <ChevronUp className="w-5 h-5 text-ink/50" /> : <ChevronDown className="w-5 h-5 text-ink/50" />}
        </div>
      </button>

      {isExpanded && (
        <div className="space-y-4 pt-3 border-t border-ink/10">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setCalibrationMode('homography');
                handleResetCalibration();
              }}
              className={cn(
                'rounded-full px-4 py-2 text-xs font-bold transition-all',
                calibrationMode === 'homography'
                  ? 'bg-ink text-white'
                  : 'bg-paper text-ink/60 hover:text-ink'
              )}
            >
              4 點泳池透視標定 (固定鏡頭)
            </button>
            <button
              type="button"
              onClick={() => {
                setCalibrationMode('distance_markers');
                handleResetCalibration();
              }}
              className={cn(
                'rounded-full px-4 py-2 text-xs font-bold transition-all',
                calibrationMode === 'distance_markers'
                  ? 'bg-ink text-white'
                  : 'bg-paper text-ink/60 hover:text-ink'
              )}
            >
              快速距離標記 (移動鏡頭適用)
            </button>
          </div>

          <p className="text-xs leading-relaxed text-ink/60">
            {calibrationMode === 'homography'
              ? '依序暫停畫面並點選泳道 4 個基準角點（P1→P2→P3→P4 建立 Homography 矩陣 H），完成後拖曳時間軸至 2 個以上時間點，點擊泳者「頭部與軀幹中心」即可算出公尺級平滑速度 V̄t。'
              : '若影片為手持跟拍或鏡頭平移，請拖曳時間軸至已知距離標記處（如 0m、15m、25m），輸入距離與階段後新增時間點。'}
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-ink/50">標定區段長度 (m)</span>
              <input
                type="number"
                min="1"
                step="1"
                value={calibratedLengthM}
                onChange={(e) => setCalibratedLengthM(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-sm font-bold text-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-ink/50">泳道寬度 (m)</span>
              <input
                type="number"
                min="0.5"
                step="0.1"
                value={calibratedWidthM}
                onChange={(e) => setCalibratedWidthM(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-sm font-bold text-ink"
              />
            </label>
            <label className="space-y-1 col-span-2 sm:col-span-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-ink/50">EMA 平滑係數 γ</span>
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
                className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-sm font-bold text-ink"
              />
            </label>
          </div>

          <div className="relative aspect-video rounded-2xl overflow-hidden bg-black border border-ink/15">
            <video
              ref={playerRef}
              src={videoUrl}
              controls
              preload="metadata"
              onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
              className="w-full h-full object-contain"
            />
            {calibrationMode === 'homography' && (
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                onClick={handleOverlayClick}
                className="absolute inset-x-0 top-0 bottom-12 w-full h-[calc(100%-3rem)] cursor-crosshair"
              >
                {poolCorners.length >= 2 && (
                  <polygon
                    points={cornersPolygonPoints}
                    fill="rgba(48, 188, 237, 0.14)"
                    stroke="#30BCED"
                    strokeWidth="0.6"
                  />
                )}
                {poolCorners.map((p, idx) => (
                  <g key={`corner-${idx}`}>
                    <circle cx={p.x * 100} cy={p.y * 100} r="1.6" fill="#30BCED" stroke="#ffffff" strokeWidth="0.5" />
                    <text x={p.x * 100 + 2} y={p.y * 100 + 1} fill="#ffffff" fontSize="3.2" fontWeight="bold">
                      P{idx + 1}
                    </text>
                  </g>
                ))}
                {waypoints.map((wp, idx) =>
                  wp.imagePoint ? (
                    <g key={wp.id}>
                      <circle
                        cx={wp.imagePoint.x * 100}
                        cy={wp.imagePoint.y * 100}
                        r="1.4"
                        fill="#f59e0b"
                        stroke="#ffffff"
                        strokeWidth="0.4"
                      />
                      <text
                        x={wp.imagePoint.x * 100 + 2}
                        y={wp.imagePoint.y * 100 + 1}
                        fill="#fef08a"
                        fontSize="2.8"
                        fontWeight="bold"
                      >
                        #{idx + 1}
                      </text>
                    </g>
                  ) : null
                )}
              </svg>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-ink">
              <Crosshair className="w-3.5 h-3.5 text-accent" />
              {calibrationMode === 'homography'
                ? poolCorners.length < 4
                  ? `請點擊：${CORNER_LABELS[poolCorners.length]}（目前 ${poolCorners.length}/4）`
                  : `已完成 4 點標定！請暫停時間軸於 [${formatTimeMMSS(currentTimeSec)}] 並點擊泳者頭軀幹中心`
                : `目前影片時間：[${formatTimeMMSS(currentTimeSec)}]（${currentTimeSec.toFixed(1)}s）`}
            </span>
            <button
              type="button"
              onClick={handleResetCalibration}
              className="inline-flex items-center gap-1 rounded-full border border-ink/15 px-3 py-1.5 text-[11px] font-bold text-ink/60 hover:text-red-500 hover:border-red-200 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重置標定
            </button>
          </div>

          <div className="grid sm:grid-cols-3 gap-3 items-end">
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-ink/50">動作階段 Phase</span>
              <select
                value={activePhase}
                onChange={(e) => setActivePhase(e.target.value as SwimPhaseLabel)}
                className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-xs font-bold text-ink"
              >
                {Object.entries(PHASE_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>{label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-ink/50">累積划手數 (選填)</span>
              <input
                type="number"
                min="0"
                step="1"
                placeholder="例如：8"
                value={strokeCountInput}
                onChange={(e) => setStrokeCountInput(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-xs font-bold text-ink"
              />
            </label>
            {calibrationMode === 'distance_markers' && (
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  placeholder="距離 (m)"
                  value={manualDistanceInput}
                  onChange={(e) => setManualDistanceInput(e.target.value)}
                  className="w-full rounded-xl border border-ink/15 bg-paper/60 px-3 py-2 text-xs font-bold text-ink"
                />
                <button
                  type="button"
                  onClick={handleAddDistanceWaypoint}
                  className="shrink-0 rounded-xl bg-ink px-4 py-2 text-xs font-bold text-white hover:bg-accent transition-colors"
                >
                  新增時間點
                </button>
              </div>
            )}
          </div>

          {waypoints.length > 0 && (
            <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
              {waypoints.map((wp, idx) => (
                <div
                  key={wp.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-paper/70 px-3 py-2 text-xs"
                >
                  <span className="font-mono font-bold text-ink">
                    #{idx + 1} [{formatTimeMMSS(wp.timestampSec)}] ({wp.timestampSec.toFixed(1)}s)
                  </span>
                  <span className="text-ink/70">
                    {PHASE_LABELS[wp.phase]}
                    {calibrationMode === 'distance_markers' && typeof wp.manualDistanceM === 'number'
                      ? ` · ${wp.manualDistanceM}m`
                      : ''}
                    {wp.strokeCount ? ` · ${wp.strokeCount} 划` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemoveWaypoint(wp.id)}
                    className="p-1 text-ink/35 hover:text-red-500 transition-colors"
                    aria-label="刪除標記點"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {profile && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-widest text-ink/50">Peak V̄</p>
                <p className="text-base font-bold text-ink">{profile.peakVelocityMps} m/s</p>
              </div>
              <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-widest text-ink/50">Mean V̄</p>
                <p className="text-base font-bold text-ink">{profile.meanVelocityMps} m/s</p>
              </div>
              <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-widest text-ink/50">速度衰減 ΔV</p>
                <p className="text-base font-bold text-ink">{profile.velocityAttenuationMps} m/s</p>
              </div>
              <div className="rounded-2xl bg-accent/5 border border-accent/15 p-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-widest text-ink/50">配速穩定度</p>
                <p className="text-base font-bold text-ink">{profile.velocityStabilityPct}%</p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
