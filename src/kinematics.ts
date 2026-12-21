/** Power Soccer chair kinematics. Court: X 0–100 = 30 m, Y 0–100 = 18 m. */

export const COURT_LENGTH_M = 30;
export const COURT_WIDTH_M = 18;

/** Real Power Soccer chair cap: 10 km/h. Older code used ~10 mph (~4.2–4.6 m/s). */
export const CHAIR_CAP_KMH = 10;
export const CHAIR_CAP_MPS = 10 / 3.6; // 2.777... m/s
export const CHAIR_CAP_MPS_ROUNDED = 2.78;

export const SPEED_FAIL_MPS = 4.0;
export const SPEED_STEP_MAX_DT_S = 3.0;
export const TELEPORT_JUMP_M = 3.5;
export const TELEPORT_JUMP_DT_S = 1.0;
export const TELEPORT_SPEED_JUMP_M = 2.5;
export const PHYS_CAP_CONSECUTIVE_STEPS = 3;
export const ACCEL_FAIL_MPS2 = 4.0;
export const OSCILLATION_MIN_SPEED_MPS = 0.6;
export const OSCILLATION_REVERSAL_COUNT = 2;
export const PING_PONG_OUT_M = 1.0;
export const PING_PONG_RETURN_M = 0.6;
export const PING_PONG_WINDOW_S = 3.0;
export const AWAY_FROM_BALL_M = 3.0;
export const OVERLAP_M = 0.55;
export const CLUSTER_M = 1.2;
export const CLUSTER_MIN_CHAIRS = 3;
export const MIN_MEDIAN_PLAYERS = 4;
export const SPARSE_FRAME_FRACTION = 0.5;
export const REPLAY_VISIBLE_GAP_S = 4.5;
export const OCCUPANCY_FRAME_S = 0.25;
export const HIGH_CONFIDENCE_MIN = 0.75;
export const KINEMATIC_CONFIDENCE_CAP = 0.74;

export type ChairTeam = "ducks" | "opponent";

export type TrackSample = {
  id: string;
  team: ChairTeam;
  t: number;
  x: number;
  y: number;
};

export type BallSample = {
  t: number;
  x: number;
  y: number;
};

export type CoordinateSystem = "meters" | "court100" | "auto";

export type ClipWindow = {
  startS: number;
  endS: number;
};

export type KinematicFailCode =
  | "KIN_SPEED"
  | "KIN_TELEPORT"
  | "KIN_PHYS_CAP"
  | "KIN_ACCEL"
  | "KIN_OSCILLATION"
  | "KIN_OVERLAP"
  | "KIN_CLUSTER"
  | "KIN_COUNT"
  | "KIN_UNAUDITABLE";

export type KinematicFailReason = {
  code: KinematicFailCode;
  team?: ChairTeam;
  id?: string;
  t?: number;
  speed_mps?: number;
  accel_mps2?: number;
  distance_m?: number;
  detail: string;
};

export type KinematicGateResult = {
  kinematic_gate: "pass" | "fail";
  kinematic_fail_reasons: KinematicFailReason[];
  max_speed_mps: number;
  max_accel_mps2: number;
  min_pair_m: number | null;
  median_players: number;
};

export type ClipTrackInput = {
  window: ClipWindow;
  ducks?: TrackSample[] | null;
  opponents?: TrackSample[] | null;
  ball?: BallSample[] | null;
  coordinateSystem?: CoordinateSystem;
  missingDucks?: number;
  missingOpponents?: number;
};

type MeterSample = TrackSample & { xM: number; yM: number };
type MeterBall = BallSample & { xM: number; yM: number };

const SAME_TIME_EPS = 0.05;

export function kmhToMps(kmh: number) {
  return kmh / 3.6;
}

export function courtToMeters(x: number, y: number, system: CoordinateSystem, samples: Array<{ x: number; y: number }>) {
  const resolved = system === "auto" ? inferCoordinateSystem(samples) : system;
  if (resolved === "court100") {
    return { xM: (x / 100) * COURT_LENGTH_M, yM: (y / 100) * COURT_WIDTH_M };
  }
  return { xM: x, yM: y };
}

export function inferCoordinateSystem(samples: Array<{ x: number; y: number }>): Exclude<CoordinateSystem, "auto"> {
  if (samples.some((sample) => sample.x > 35 || sample.y > 25 || sample.x < -1 || sample.y < -1)) {
    return "court100";
  }
  return "meters";
}

function hypot(dx: number, dy: number) {
  return Math.hypot(dx, dy);
}

function inWindow(t: number, window: ClipWindow) {
  return t >= window.startS - SAME_TIME_EPS && t <= window.endS + SAME_TIME_EPS;
}

function toMeterTracks(samples: TrackSample[], system: CoordinateSystem): MeterSample[] {
  return samples.map((sample) => {
    const meters = courtToMeters(sample.x, sample.y, system, samples);
    return { ...sample, ...meters };
  });
}

function toMeterBall(samples: BallSample[], system: CoordinateSystem, trackSamples: TrackSample[]): MeterBall[] {
  const combined = [...trackSamples, ...samples.map((sample) => ({ x: sample.x, y: sample.y }))];
  return samples.map((sample) => {
    const meters = courtToMeters(sample.x, sample.y, system, combined);
    return { ...sample, ...meters };
  });
}

function groupByIdentity(samples: MeterSample[]) {
  const groups = new Map<string, MeterSample[]>();
  for (const sample of samples) {
    const key = `${sample.team}:${sample.id}`;
    const list = groups.get(key) ?? [];
    list.push(sample);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.t - b.t);
  }
  return groups;
}

function median(values: number[]) {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function nearestBall(ball: MeterBall[], t: number): MeterBall | null {
  if (!ball.length) {
    return null;
  }
  let best = ball[0];
  let bestDt = Math.abs(ball[0].t - t);
  for (const sample of ball) {
    const dt = Math.abs(sample.t - t);
    if (dt < bestDt) {
      best = sample;
      bestDt = dt;
    }
  }
  return bestDt <= REPLAY_VISIBLE_GAP_S ? best : null;
}

function interpolateIdentity(samples: MeterSample[], t: number): MeterSample | null {
  if (!samples.length) {
    return null;
  }
  let prev: MeterSample | null = null;
  let next: MeterSample | null = null;
  for (const sample of samples) {
    if (sample.t <= t) {
      prev = sample;
    }
    if (sample.t >= t && !next) {
      next = sample;
    }
  }
  if (prev && Math.abs(prev.t - t) <= SAME_TIME_EPS) {
    return prev;
  }
  if (next && Math.abs(next.t - t) <= SAME_TIME_EPS) {
    return next;
  }
  if (prev && next && next.t - prev.t <= REPLAY_VISIBLE_GAP_S && next.t !== prev.t) {
    const alpha = (t - prev.t) / (next.t - prev.t);
    return {
      ...prev,
      t,
      xM: prev.xM + (next.xM - prev.xM) * alpha,
      yM: prev.yM + (next.yM - prev.yM) * alpha,
    };
  }
  const nearest = [prev, next].filter((sample): sample is MeterSample => Boolean(sample)).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  if (nearest && Math.abs(nearest.t - t) <= REPLAY_VISIBLE_GAP_S) {
    return nearest;
  }
  return null;
}

function occupancyFrames(window: ClipWindow) {
  const frames: number[] = [];
  if (window.endS < window.startS) {
    return frames;
  }
  for (let t = window.startS; t <= window.endS + 1e-9; t += OCCUPANCY_FRAME_S) {
    frames.push(Number(t.toFixed(4)));
  }
  if (!frames.length) {
    frames.push(window.startS);
  }
  return frames;
}

function pushReason(reasons: KinematicFailReason[], reason: KinematicFailReason) {
  const duplicate = reasons.some(
    (existing) =>
      existing.code === reason.code &&
      existing.id === reason.id &&
      existing.team === reason.team &&
      existing.t === reason.t &&
      existing.detail === reason.detail,
  );
  if (!duplicate) {
    reasons.push(reason);
  }
}

export function evaluateKinematicPlausibility(input: ClipTrackInput): KinematicGateResult {
  const reasons: KinematicFailReason[] = [];
  const ducks = (input.ducks ?? []).filter((sample) => inWindow(sample.t, input.window));
  const opponents = (input.opponents ?? []).filter((sample) => inWindow(sample.t, input.window));
  const ball = (input.ball ?? []).filter((sample) => inWindow(sample.t, input.window));
  const missingTracks = input.ducks == null && input.opponents == null;
  const emptyTracks = ducks.length === 0 && opponents.length === 0;

  if (missingTracks || emptyTracks) {
    pushReason(reasons, {
      code: "KIN_UNAUDITABLE",
      detail: missingTracks ? "missing 2D tracks" : "no 2D samples in clip window",
    });
  }

  const duckCount = input.missingDucks ?? new Set(ducks.map((sample) => sample.id)).size;
  const opponentCount = input.missingOpponents ?? new Set(opponents.map((sample) => sample.id)).size;
  if (!missingTracks && duckCount === 0) {
    pushReason(reasons, { code: "KIN_COUNT", team: "ducks", detail: "missing_ducks(0)" });
  }
  if (!missingTracks && opponentCount === 0) {
    pushReason(reasons, { code: "KIN_COUNT", team: "opponent", detail: "missing_opponents(0)" });
  }

  const system = input.coordinateSystem ?? "auto";
  const meterDucks = toMeterTracks(ducks, system);
  const meterOpponents = toMeterTracks(opponents, system);
  const meterBall = toMeterBall(ball, system, [...ducks, ...opponents]);
  const allTracks = [...meterDucks, ...meterOpponents];
  const identities = groupByIdentity(allTracks);

  let maxSpeed = 0;
  let maxAccel = 0;
  let minPair: number | null = null;

  for (const samples of identities.values()) {
    let consecutiveCap = 0;
    const velocities: Array<{ t: number; vx: number; vy: number; speed: number; dt: number; from: MeterSample; to: MeterSample }> = [];

    for (let i = 1; i < samples.length; i += 1) {
      const prev = samples[i - 1];
      const next = samples[i];
      const dt = next.t - prev.t;
      if (dt <= 0) {
        continue;
      }
      const distance = hypot(next.xM - prev.xM, next.yM - prev.yM);
      const speed = distance / dt;
      maxSpeed = Math.max(maxSpeed, speed);
      const vx = (next.xM - prev.xM) / dt;
      const vy = (next.yM - prev.yM) / dt;
      velocities.push({ t: next.t, vx, vy, speed, dt, from: prev, to: next });

      if (dt <= SPEED_STEP_MAX_DT_S && speed > SPEED_FAIL_MPS) {
        pushReason(reasons, {
          code: "KIN_SPEED",
          team: next.team,
          id: next.id,
          t: next.t,
          speed_mps: Number(speed.toFixed(3)),
          distance_m: Number(distance.toFixed(3)),
          detail: `${next.team} ${next.id} step ${speed.toFixed(2)} m/s`,
        });
      }

      const teleport =
        (distance >= TELEPORT_JUMP_M && dt <= TELEPORT_JUMP_DT_S) ||
        (distance >= TELEPORT_SPEED_JUMP_M && speed > SPEED_FAIL_MPS);
      if (teleport) {
        pushReason(reasons, {
          code: "KIN_TELEPORT",
          team: next.team,
          id: next.id,
          t: next.t,
          speed_mps: Number(speed.toFixed(3)),
          distance_m: Number(distance.toFixed(3)),
          detail: `${next.team} ${next.id} jumped ${distance.toFixed(2)} m in ${dt.toFixed(2)} s`,
        });
      }

      if (speed > CHAIR_CAP_MPS_ROUNDED) {
        consecutiveCap += 1;
        if (consecutiveCap >= PHYS_CAP_CONSECUTIVE_STEPS) {
          pushReason(reasons, {
            code: "KIN_PHYS_CAP",
            team: next.team,
            id: next.id,
            t: next.t,
            speed_mps: Number(speed.toFixed(3)),
            detail: `${next.team} ${next.id} ${consecutiveCap} consecutive steps > ${CHAIR_CAP_MPS_ROUNDED} m/s (10 km/h)`,
          });
        }
      } else {
        consecutiveCap = 0;
      }
    }

    let reversals = 0;
    for (let i = 1; i < velocities.length; i += 1) {
      const prev = velocities[i - 1];
      const next = velocities[i];
      if (prev.dt > SPEED_STEP_MAX_DT_S || next.dt > SPEED_STEP_MAX_DT_S) {
        continue;
      }
      const midPrev = (prev.from.t + prev.to.t) / 2;
      const midNext = (next.from.t + next.to.t) / 2;
      const dt = Math.max(midNext - midPrev, 1e-6);
      const accel = hypot(next.vx - prev.vx, next.vy - prev.vy) / dt;
      maxAccel = Math.max(maxAccel, accel);
      if (accel > ACCEL_FAIL_MPS2) {
        pushReason(reasons, {
          code: "KIN_ACCEL",
          team: next.to.team,
          id: next.to.id,
          t: next.to.t,
          accel_mps2: Number(accel.toFixed(3)),
          detail: `${next.to.team} ${next.to.id} accel ${accel.toFixed(2)} m/s²`,
        });
      }

      const reversed = prev.vx * next.vx + prev.vy * next.vy < 0;
      if (reversed && prev.speed >= OSCILLATION_MIN_SPEED_MPS && next.speed >= OSCILLATION_MIN_SPEED_MPS) {
        reversals += 1;
        const ballAt = nearestBall(meterBall, next.to.t);
        if (ballAt) {
          const away = hypot(next.to.xM - ballAt.xM, next.to.yM - ballAt.yM);
          if (away >= AWAY_FROM_BALL_M) {
            pushReason(reasons, {
              code: "KIN_OSCILLATION",
              team: next.to.team,
              id: next.to.id,
              t: next.to.t,
              distance_m: Number(away.toFixed(3)),
              detail: `${next.to.team} ${next.to.id} reversed ${away.toFixed(2)} m from the ball`,
            });
          }
        }
      }
    }

    if (reversals >= OSCILLATION_REVERSAL_COUNT) {
      const last = samples[samples.length - 1];
      pushReason(reasons, {
        code: "KIN_OSCILLATION",
        team: last.team,
        id: last.id,
        t: last.t,
        detail: `${last.team} ${last.id} ${reversals} velocity reversals`,
      });
    }

    for (let i = 0; i < samples.length; i += 1) {
      for (let j = i + 1; j < samples.length; j += 1) {
        const a = samples[i];
        const b = samples[j];
        if (b.t - a.t > PING_PONG_WINDOW_S) {
          break;
        }
        const out = hypot(b.xM - a.xM, b.yM - a.yM);
        if (out < PING_PONG_OUT_M) {
          continue;
        }
        for (let k = j + 1; k < samples.length; k += 1) {
          const c = samples[k];
          if (c.t - a.t > PING_PONG_WINDOW_S) {
            break;
          }
          const back = hypot(c.xM - a.xM, c.yM - a.yM);
          if (back <= PING_PONG_RETURN_M) {
            pushReason(reasons, {
              code: "KIN_OSCILLATION",
              team: a.team,
              id: a.id,
              t: c.t,
              distance_m: Number(out.toFixed(3)),
              detail: `${a.team} ${a.id} A→B→A ping-pong ${out.toFixed(2)} m out`,
            });
          }
        }
      }
    }
  }

  const frames = occupancyFrames(input.window);
  const visibleCounts: number[] = [];
  let sparseFrames = 0;
  const identityLists = [...identities.values()];

  for (const t of frames) {
    const plotted: MeterSample[] = [];
    for (const samples of identityLists) {
      const pose = interpolateIdentity(samples, t);
      if (pose) {
        plotted.push(pose);
      }
    }
    visibleCounts.push(plotted.length);
    if (plotted.length < MIN_MEDIAN_PLAYERS) {
      sparseFrames += 1;
    }

    for (let i = 0; i < plotted.length; i += 1) {
      for (let j = i + 1; j < plotted.length; j += 1) {
        const distance = hypot(plotted[i].xM - plotted[j].xM, plotted[i].yM - plotted[j].yM);
        minPair = minPair == null ? distance : Math.min(minPair, distance);
        if (distance < OVERLAP_M) {
          pushReason(reasons, {
            code: "KIN_OVERLAP",
            t,
            distance_m: Number(distance.toFixed(3)),
            detail: `${plotted[i].team}:${plotted[i].id} and ${plotted[j].team}:${plotted[j].id} overlap ${distance.toFixed(2)} m`,
          });
        }
      }
    }

    for (let i = 0; i < plotted.length; i += 1) {
      const neighbors = plotted.filter(
        (other, index) => index !== i && hypot(plotted[i].xM - other.xM, plotted[i].yM - other.yM) <= CLUSTER_M,
      );
      if (neighbors.length + 1 >= CLUSTER_MIN_CHAIRS) {
        pushReason(reasons, {
          code: "KIN_CLUSTER",
          t,
          detail: `${neighbors.length + 1} chairs inside ${CLUSTER_M.toFixed(2)} m`,
        });
        break;
      }
    }
  }

  const medianPlayers = median(visibleCounts);
  if (!missingTracks && !emptyTracks) {
    if (medianPlayers < MIN_MEDIAN_PLAYERS) {
      pushReason(reasons, {
        code: "KIN_COUNT",
        detail: `median players ${medianPlayers} < ${MIN_MEDIAN_PLAYERS}`,
      });
    }
    if (frames.length && sparseFrames / frames.length >= SPARSE_FRAME_FRACTION) {
      pushReason(reasons, {
        code: "KIN_COUNT",
        detail: `${Math.round((sparseFrames / frames.length) * 100)}% of frames have < ${MIN_MEDIAN_PLAYERS} chairs`,
      });
    }
    if (visibleCounts.some((count) => count === 0) && medianPlayers === 0) {
      pushReason(reasons, { code: "KIN_COUNT", detail: "0 chairs on 2D replay" });
    }
  }

  return {
    kinematic_gate: reasons.length ? "fail" : "pass",
    kinematic_fail_reasons: reasons,
    max_speed_mps: Number(maxSpeed.toFixed(3)),
    max_accel_mps2: Number(maxAccel.toFixed(3)),
    min_pair_m: minPair == null ? null : Number(minPair.toFixed(3)),
    median_players: medianPlayers,
  };
}
