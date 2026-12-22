import React from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, AlertTriangle, Cpu, Gauge, Layers, TrendingDown } from 'lucide-react';
import type { KinematicDiagnostics, KinematicSummary } from '../types';
import { formatTimeMMSS, getPhaseLabelZh } from '../../utils/kinematics';

interface KinematicReportSectionProps {
  kinematicProfile?: KinematicSummary | null;
  kinematicDiagnostics?: KinematicDiagnostics | null;
  renderText: (text?: string) => React.ReactNode;
}

export function KinematicReportSection({
  kinematicProfile,
  kinematicDiagnostics,
  renderText,
}: KinematicReportSectionProps) {
  if (!kinematicProfile && !kinematicDiagnostics) {
    return null;
  }

  const chartData = (kinematicProfile?.samples || [])
    .filter((sample) => sample.instantaneousVelocityMps !== null || sample.emaVelocityMps !== null)
    .map((sample) => ({
      label: formatTimeMMSS(sample.timestampSec),
      distanceLabel: `${sample.cumulativeDistanceM.toFixed(1)}m`,
      instantVelocity: sample.instantaneousVelocityMps,
      emaVelocity: sample.emaVelocityMps,
      phase: sample.phase,
    }));

  const calibrationLabel =
    kinematicProfile?.calibrationMode === 'homography'
      ? '4 點 Homography 透視標定'
      : kinematicProfile?.calibrationMode === 'distance_markers'
        ? '多點距離錨點校正'
        : kinematicProfile?.cameraMotionMode === 'panning'
          ? '自動水平鏡頭平移補償'
          : '固定鏡頭自動比例量測';

  return (
    <section className="space-y-6 rounded-[2rem] border border-accent/20 bg-paper/40 p-5 sm:p-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-accent">
            PMC13625447 · Vision-Language Kinematic Profiling
          </p>
          <h3 className="mt-1 flex items-center gap-2 text-lg sm:text-xl font-bold text-ink">
            <Gauge className="w-5 h-5 text-accent" />
            運動學速度曲線與階段診斷
          </h3>
        </div>
        {kinematicDiagnostics?.estimatedStrokeRate && (
          <span className="inline-flex w-fit items-center rounded-full bg-ink px-3 py-1 text-[10px] font-bold text-white">
            划頻／週期：{kinematicDiagnostics.estimatedStrokeRate}
          </span>
        )}
      </div>

      {kinematicProfile?.detectorModel && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-ink px-4 py-3 text-[11px] font-bold text-white">
          <Cpu className="w-4 h-4 text-accent shrink-0" />
          <span>{kinematicProfile.detectorModel}</span>
          <span className="text-white/40">|</span>
          <span className="text-accent">追蹤率 {kinematicProfile.trackingRatePct ?? 0}%</span>
          <span className="text-white/40">|</span>
          <span>偵測 {kinematicProfile.detectedFrames ?? 0}/{kinematicProfile.sampledFrames ?? 0} 幀</span>
          <span className="text-white/40">|</span>
          <span>平均信心 {kinematicProfile.meanConfidencePct ?? 0}%</span>
          <span className="text-white/40">|</span>
          <span className="text-white/80">{calibrationLabel}</span>
          <span className="text-white/40">|</span>
          <span className="text-emerald-300">純量化數據驅動 Stage-3 診斷（未傳送原始影片供 AI 猜測）</span>
        </div>
      )}

      {kinematicProfile && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
          <div className="rounded-2xl border border-ink/10 bg-white p-4 text-center shadow-sm">
            <p className="text-[10px] font-bold tracking-widest text-ink/45">Peak V̄ 峰值速度</p>
            <p className="mt-1 text-xl font-bold text-ink">{kinematicProfile.peakVelocityMps} m/s</p>
          </div>
          <div className="rounded-2xl border border-ink/10 bg-white p-4 text-center shadow-sm">
            <p className="text-[10px] font-bold tracking-widest text-ink/45">EMA Mean V̄</p>
            <p className="mt-1 text-xl font-bold text-ink">{kinematicProfile.meanVelocityMps} m/s</p>
          </div>
          <div className="rounded-2xl border border-ink/10 bg-white p-4 text-center shadow-sm">
            <p className="text-[10px] font-bold tracking-widest text-ink/45">ΔV 速度衰減</p>
            <p className="mt-1 text-xl font-bold text-ink">{kinematicProfile.velocityAttenuationMps} m/s</p>
          </div>
          <div className="rounded-2xl border border-ink/10 bg-white p-4 text-center shadow-sm">
            <p className="text-[10px] font-bold tracking-widest text-ink/45">配速穩定度</p>
            <p className="mt-1 text-xl font-bold text-ink">{kinematicProfile.velocityStabilityPct}%</p>
          </div>
        </div>
      )}

      {kinematicProfile && (kinematicProfile.strokeDurationDriftSec !== null || kinematicProfile.estimatedStrokeRateSpm) && (
        <p className="text-xs font-bold text-ink/70 bg-white border border-ink/10 rounded-2xl px-4 py-2.5">
          {kinematicProfile.estimatedStrokeRateSpm ? `量化划頻：${kinematicProfile.estimatedStrokeRateSpm} 划/分 · ` : ''}
          平均單次划水時間：{kinematicProfile.meanStrokeDurationSec ?? '--'} 秒
          {kinematicProfile.strokeDurationDriftSec !== null && (
            <> · 後段划水週期變化 ΔT：{kinematicProfile.strokeDurationDriftSec >= 0 ? '+' : ''}{kinematicProfile.strokeDurationDriftSec} 秒</>
          )}
          {kinematicProfile.estimatedDpsM ? ` · 估算 eDPS：${kinematicProfile.estimatedDpsM} m/划` : ''}
        </p>
      )}

      {kinematicProfile?.segments && kinematicProfile.segments.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-ink/10 bg-white shadow-sm">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-ink/10 bg-paper/70 text-[10px] uppercase tracking-widest text-ink/50">
              <tr>
                <th className="px-4 py-3">分段</th>
                <th className="px-4 py-3">時間區間</th>
                <th className="px-4 py-3">距離區間</th>
                <th className="px-4 py-3">階段</th>
                <th className="px-4 py-3">均速</th>
                <th className="px-4 py-3">峰值</th>
                <th className="px-4 py-3">YOLOv11 信心</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/5">
              {kinematicProfile.segments.map((seg) => (
                <tr key={seg.label} className="hover:bg-paper/40">
                  <td className="px-4 py-2.5 font-bold text-ink">{seg.label}</td>
                  <td className="px-4 py-2.5 font-mono">
                    {renderText(`[${formatTimeMMSS(seg.startTimeSec)}]`)} – {formatTimeMMSS(seg.endTimeSec)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-ink/70">
                    {seg.startDistM.toFixed(1)}m → {seg.endDistM.toFixed(1)}m
                  </td>
                  <td className="px-4 py-2.5 font-bold text-accent">{getPhaseLabelZh(seg.phase)}</td>
                  <td className="px-4 py-2.5 font-bold text-ink">{seg.meanVelocityMps.toFixed(2)} m/s</td>
                  <td className="px-4 py-2.5 text-ink/70">{seg.peakVelocityMps.toFixed(2)} m/s</td>
                  <td className="px-4 py-2.5 text-ink/70">{seg.meanConfPct.toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {chartData.length >= 2 && (
        <div className="rounded-2xl border border-ink/10 bg-white p-4 sm:p-5 shadow-sm">
          <p className="mb-3 text-[10px] font-bold tracking-widest text-ink/45">
            瞬時速度 Vt vs. EMA 平滑速度 V̄t (m/s)
          </p>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 16, right: 20, left: 8, bottom: 12 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="distanceLabel" padding={{ left: 16, right: 16 }} tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis
                  width={62}
                  tick={{ fontSize: 11, fill: '#475569' }}
                  unit=" m/s"
                  domain={[
                    (dataMin: number) => Math.max(0, Number((dataMin - 0.15).toFixed(2))),
                    (dataMax: number) => Number((dataMax + 0.15).toFixed(2)),
                  ]}
                />
                <Tooltip
                  formatter={(value: unknown, name: unknown) => [
                    typeof value === 'number' ? `${value.toFixed(2)} m/s` : '--',
                    String(name),
                  ]}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line
                  type="monotone"
                  dataKey="instantVelocity"
                  name="瞬時速度 Vt"
                  stroke="#94a3b8"
                  strokeDasharray="5 5"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="emaVelocity"
                  name="EMA 平滑速度 V̄t"
                  stroke="#30BCED"
                  strokeWidth={3}
                  dot={{ r: 4, fill: '#30BCED' }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {kinematicDiagnostics && (
        <div className="grid md:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-ink/10 bg-white p-5 space-y-2 shadow-sm">
            <h4 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-accent">
              <Layers className="w-3.5 h-3.5" />
              階段運動學分析
            </h4>
            <div className="text-xs sm:text-sm leading-relaxed text-ink/75 whitespace-pre-wrap">
              {renderText(kinematicDiagnostics.phaseAnalysis)}
            </div>
          </div>
          <div className="rounded-2xl border border-ink/10 bg-white p-5 space-y-2 shadow-sm">
            <h4 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-accent">
              <Activity className="w-3.5 h-3.5" />
              配速策略識別
            </h4>
            <div className="text-xs sm:text-sm leading-relaxed text-ink/75 whitespace-pre-wrap">
              {renderText(kinematicDiagnostics.pacingStrategy)}
            </div>
          </div>
          <div className="rounded-2xl border border-ink/10 bg-white p-5 space-y-2 shadow-sm">
            <h4 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-accent">
              <TrendingDown className="w-3.5 h-3.5" />
              疲勞與推進衰減評估
            </h4>
            <div className="text-xs sm:text-sm leading-relaxed text-ink/75 whitespace-pre-wrap">
              {renderText(kinematicDiagnostics.fatigueAssessment)}
            </div>
          </div>
        </div>
      )}

      {kinematicDiagnostics?.occlusionNote && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-900">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
          <div>
            <span className="font-bold">水花遮擋與量化限制備註：</span>
            {renderText(kinematicDiagnostics.occlusionNote)}
          </div>
        </div>
      )}
    </section>
  );
}
