import { describe, expect, it } from "vitest";
import {
  applyKinematicConfidenceGate,
  buildClipAuditExportPayload,
  computeUTrack,
  sampleHighConfidenceAuditClips,
  type ClipAuditRecord,
} from "./clipConfidence";
import type { TrackSample } from "./kinematics";

function chair(id: string, team: TrackSample["team"], t: number, x: number, y: number): TrackSample {
  return { id, team, t, x, y };
}

function line(id: string, team: TrackSample["team"], x0: number, y0: number, vx: number): TrackSample[] {
  return [0, 1, 2, 3, 4].map((t) => chair(id, team, t, x0 + vx * t, y0));
}

function plausibleClip(overrides: Partial<ClipAuditRecord> = {}): ClipAuditRecord {
  return {
    clip_id: "C02_goal2",
    window: { startS: 0, endS: 4 },
    ducks_positions: [
      ...line("d1", "ducks", 4, 3, 0.4),
      ...line("d2", "ducks", 4, 8, 0.4),
      ...line("d3", "ducks", 4, 13, 0.4),
      ...line("gk", "ducks", 2, 9, 0.1),
    ],
    opp_positions: [
      ...line("o1", "opponent", 22, 3, -0.4),
      ...line("o2", "opponent", 22, 8, -0.4),
      ...line("o3", "opponent", 22, 13, -0.4),
      ...line("ogk", "opponent", 28, 9, -0.1),
    ],
    original_confidence: 0.95,
    event_confidence: 0.95,
    is_high_confidence_audit: true,
    ...overrides,
  };
}

describe("computeUTrack", () => {
  it("raises uncertainty and records missing occupancy", () => {
    const result = computeUTrack({
      window: { startS: 0, endS: 4 },
      ducks: [],
      opponents: [],
    });
    expect(result.reasons).toEqual(expect.arrayContaining(["missing_ducks(0)", "missing_opponents(0)"]));
    expect(result.u_track).toBeGreaterThanOrEqual(0.26);
    expect(result.kinematic.kinematic_gate).toBe("fail");
  });
});

describe("High-Confidence audit kinematic downgrade", () => {
  it("never stamps a failing clip as High Confidence and caps confidence at 0.74", () => {
    const failing = plausibleClip({
      clip_id: "Q12",
      ducks_positions: [
        ...line("d1", "ducks", 4, 3, 4.5),
        ...line("d2", "ducks", 4, 8, 0.4),
        ...line("d3", "ducks", 4, 13, 0.4),
        ...line("gk", "ducks", 2, 9, 0.1),
      ],
    });
    const gated = applyKinematicConfidenceGate(failing);
    expect(gated.kinematic_gate).toBe("fail");
    expect(gated.is_high_confidence_audit).toBe(false);
    expect(gated.confidence).toBeLessThanOrEqual(0.74);
    expect(gated.event_confidence).toBe(0.95);
    expect(gated.queue_reason).toBe("kinematic_implausible");
    expect(gated.kinematic_fail_reasons?.length).toBeGreaterThan(0);
  });

  it("keeps a passing high-confidence clip eligible", () => {
    const gated = applyKinematicConfidenceGate(plausibleClip());
    expect(gated.kinematic_gate).toBe("pass");
    expect(gated.confidence).toBe(0.95);
    expect(gated.is_high_confidence_audit).toBe(true);
  });

  it("excludes kinematic failures from the High-Confidence audit sample", () => {
    const sampled = sampleHighConfidenceAuditClips([
      plausibleClip({ clip_id: "PASS", is_high_confidence_audit: false }),
      plausibleClip({
        clip_id: "FAIL",
        is_high_confidence_audit: true,
        opp_positions: [
          ...line("o1", "opponent", 22, 3, -5),
          ...line("o2", "opponent", 22, 8, -0.4),
          ...line("o3", "opponent", 22, 13, -0.4),
          ...line("ogk", "opponent", 28, 9, -0.1),
        ],
      }),
    ]);
    expect(sampled.map((clip) => clip.clip_id)).toEqual(["PASS"]);
    expect(sampled[0]?.is_high_confidence_audit).toBe(true);
  });

  it("emits structured kinematic_fail_reasons in clip/audit JSON payloads", () => {
    const payload = buildClipAuditExportPayload(
      [
        plausibleClip({
          clip_id: "Q08",
          ducks_positions: [],
          opp_positions: [],
          original_confidence: 0.93,
        }),
      ],
      "2026-12-21T00:00:00.000Z",
    );
    expect(payload.clips[0]?.kinematic_gate).toBe("fail");
    expect(payload.clips[0]?.is_high_confidence_audit).toBe(false);
    expect(payload.clips[0]?.confidence).toBeLessThanOrEqual(0.74);
    expect(payload.clips[0]?.kinematic_fail_reasons?.some((reason) => reason.code === "KIN_UNAUDITABLE")).toBe(true);
    expect(JSON.parse(JSON.stringify(payload)).clips[0].kinematic_fail_reasons[0]).toEqual(
      expect.objectContaining({ code: expect.any(String), detail: expect.any(String) }),
    );
  });
});
