import {
  HIGH_CONFIDENCE_MIN,
  KINEMATIC_CONFIDENCE_CAP,
  evaluateKinematicPlausibility,
  type BallSample,
  type ClipTrackInput,
  type ClipWindow,
  type KinematicFailReason,
  type KinematicGateResult,
  type TrackSample,
} from "./kinematics";

export type TrackUncertaintyInput = ClipTrackInput & {
  ballYoloRatio?: number;
  occlusionRatio?: number;
  idMargin?: number;
  missingGk?: boolean;
  gimbalStall?: boolean;
  weakHomography?: boolean;
  nDucks?: number;
};

export type TrackUncertaintyResult = {
  u_track: number;
  reasons: string[];
  kinematic: KinematicGateResult;
};

export type ClipAuditRecord = {
  clip_id: string;
  window: ClipWindow;
  ducks_positions?: TrackSample[] | null;
  opp_positions?: TrackSample[] | null;
  ball_path?: BallSample[] | null;
  original_confidence?: number;
  event_confidence?: number;
  confidence?: number;
  u_track?: number;
  is_high_confidence_audit?: boolean;
  flagged?: boolean;
  vlm_status?: string;
  queue_reason?: string;
  kinematic_gate?: "pass" | "fail";
  kinematic_fail_reasons?: KinematicFailReason[];
};

export type ClipAuditExportPayload = {
  exported_at: string;
  clips: ClipAuditRecord[];
};

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

export function computeUTrack(input: TrackUncertaintyInput): TrackUncertaintyResult {
  const reasons: string[] = [];
  let u = 0;

  const ducks = input.ducks ?? [];
  const opponents = input.opponents ?? [];
  const nDucks = input.nDucks ?? new Set(ducks.map((sample) => sample.id)).size;
  const nOpponents = new Set(opponents.map((sample) => sample.id)).size;

  if (nDucks <= 0) {
    u += 0.35;
    reasons.push("missing_ducks(0)");
  } else if (nDucks === 1) {
    u += 0.2;
    reasons.push("duck_dropout(1)");
  } else if (nDucks === 2) {
    u += 0.1;
    reasons.push("duck_dropout(2)");
  }

  if (nOpponents <= 0) {
    u += 0.25;
    reasons.push("missing_opponents(0)");
  }

  if (input.missingGk) {
    u += 0.1;
    reasons.push("missing_gk");
  }
  if (input.gimbalStall) {
    u += 0.15;
    reasons.push("gimbal_stall");
  }
  if (input.weakHomography) {
    u += 0.15;
    reasons.push("weak_homography");
  }
  if (input.ballYoloRatio != null && input.ballYoloRatio < 0.5) {
    u += 0.1;
    reasons.push("low_ball_yolo");
  }
  if (input.occlusionRatio != null && input.occlusionRatio > 0.4) {
    u += 0.1;
    reasons.push("occlusion");
  }
  if (input.idMargin != null && input.idMargin < 0.15) {
    u += 0.1;
    reasons.push("weak_id_margin");
  }

  const kinematic = evaluateKinematicPlausibility(input);
  if (kinematic.kinematic_gate === "fail") {
    u = Math.max(u, 1 - KINEMATIC_CONFIDENCE_CAP);
    reasons.push(...kinematic.kinematic_fail_reasons.map((reason) => reason.code));
  }

  return {
    u_track: Number(clamp01(u).toFixed(4)),
    reasons,
    kinematic,
  };
}

export function applyKinematicConfidenceGate(clip: ClipAuditRecord): ClipAuditRecord {
  const uncertainty = computeUTrack({
    window: clip.window,
    ducks: clip.ducks_positions,
    opponents: clip.opp_positions,
    ball: clip.ball_path,
  });
  const eventConfidence = clip.event_confidence ?? clip.original_confidence ?? clip.confidence ?? 1 - uncertainty.u_track;
  const original = clip.original_confidence ?? clip.confidence ?? eventConfidence;
  const failed = uncertainty.kinematic.kinematic_gate === "fail";
  const confidence = failed ? Math.min(original, KINEMATIC_CONFIDENCE_CAP) : original;
  const highConfidenceEligible = !failed && !clip.flagged && confidence >= HIGH_CONFIDENCE_MIN;

  return {
    ...clip,
    event_confidence: Number(eventConfidence.toFixed(4)),
    original_confidence: Number(original.toFixed(4)),
    confidence: Number(confidence.toFixed(4)),
    u_track: uncertainty.u_track,
    kinematic_gate: uncertainty.kinematic.kinematic_gate,
    kinematic_fail_reasons: uncertainty.kinematic.kinematic_fail_reasons,
    is_high_confidence_audit: highConfidenceEligible ? Boolean(clip.is_high_confidence_audit) : false,
    queue_reason: failed
      ? "kinematic_implausible"
      : highConfidenceEligible && clip.is_high_confidence_audit
        ? clip.queue_reason ?? "high_confidence_audit"
        : clip.queue_reason,
  };
}

export function sampleHighConfidenceAuditClips(
  clips: ClipAuditRecord[],
  options?: { minConfidence?: number; sampleFraction?: number },
): ClipAuditRecord[] {
  const minConfidence = options?.minConfidence ?? HIGH_CONFIDENCE_MIN;
  const sampleFraction = options?.sampleFraction ?? 0.12;
  const gated = clips.map(applyKinematicConfidenceGate);
  const eligible = gated
    .filter(
      (clip) =>
        clip.kinematic_gate === "pass" &&
        !clip.flagged &&
        (clip.confidence ?? 0) >= minConfidence,
    )
    .sort((a, b) => a.clip_id.localeCompare(b.clip_id));

  if (!eligible.length) {
    return [];
  }

  const sampleCount = Math.max(1, Math.round(eligible.length * sampleFraction));
  const stride = Math.max(1, Math.floor(eligible.length / sampleCount));
  const sampled: ClipAuditRecord[] = [];
  for (let i = 0; i < eligible.length && sampled.length < sampleCount; i += stride) {
    sampled.push({
      ...eligible[i],
      is_high_confidence_audit: true,
      queue_reason: "high_confidence_audit",
    });
  }
  return sampled;
}

export function buildClipAuditExportPayload(clips: ClipAuditRecord[], exportedAt = new Date().toISOString()): ClipAuditExportPayload {
  return {
    exported_at: exportedAt,
    clips: clips.map(applyKinematicConfidenceGate),
  };
}

export function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
