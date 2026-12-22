import type { KinematicSummary, TrackedBoxSample } from '../utils/kinematics';

export interface KinematicDiagnostics {
  phaseAnalysis: string;
  pacingStrategy: string;
  fatigueAssessment: string;
  occlusionNote?: string | null;
  estimatedStrokeRate?: string | null;
}

export type { KinematicSummary, TrackedBoxSample };

export interface KeypointData {
  frame: number;
  bodyAngle: number; // Angle relative to horizontal
  elbowAngle: number;
  kneeAngle: number;
  phase: string;
}

export type AnalysisMode = 'A' | 'B';

export interface AthleteProfile {
  gender: 'M' | 'F' | '';
  birthDate: string;
  modeAUsage: {
    count: number;
    month: string;
  };
}

export interface AnalysisReport {
  mode: AnalysisMode;
  // Mode A Fields
  impression?: string;
  stroke?: string;
  findings?: {
    metaphor: string;
    analysis: string; // Internal technical analysis
  }[];
  suggestions?: {
    mnemonic: string;
    drill: {
      name: string;
      purpose: string;
    };
  }[];
  // Mode B Fields
  performanceMetrics?: {
    swolf: number;
    dps: number;
    css?: string;
    finaPoints?: number;
    analysis: string;
  };
  metrics?: {
    swolf: number;
    dps: number;
    css?: string;
    finaPoints?: number;
    analysis: string;
  };
  trainingPlan?: {
    warmup: string;
    drills: string;
    mainSet: string;
    coolDown: string;
  };
  // PMC13625447 Vision-Language Kinematic Profiling
  kinematicDiagnostics?: KinematicDiagnostics | null;
  kinematicProfile?: KinematicSummary | null;
  // Common
  growthAdvice: string;
  missingData?: string[];
}

export type StrokeType = 'Freestyle' | 'Breaststroke' | 'Backstroke' | 'Butterfly';
