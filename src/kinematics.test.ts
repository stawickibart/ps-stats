import { describe, expect, it } from "vitest";
import {
  CHAIR_CAP_MPS_ROUNDED,
  evaluateKinematicPlausibility,
  kmhToMps,
  type ClipWindow,
  type TrackSample,
} from "./kinematics";

const WINDOW: ClipWindow = { startS: 0, endS: 4 };

function chair(id: string, team: TrackSample["team"], t: number, x: number, y: number): TrackSample {
  return { id, team, t, x, y };
}

function line(
  id: string,
  team: TrackSample["team"],
  x0: number,
  y0: number,
  vx: number,
  vy: number,
  times = [0, 1, 2, 3, 4],
): TrackSample[] {
  return times.map((t) => chair(id, team, t, x0 + vx * t, y0 + vy * t));
}

function plausibleFloor(): { ducks: TrackSample[]; opponents: TrackSample[] } {
  return {
    ducks: [
      ...line("d1", "ducks", 4, 3, 0.4, 0),
      ...line("d2", "ducks", 4, 8, 0.4, 0),
      ...line("d3", "ducks", 4, 13, 0.4, 0),
      ...line("gk", "ducks", 2, 9, 0.1, 0),
    ],
    opponents: [
      ...line("o1", "opponent", 22, 3, -0.4, 0),
      ...line("o2", "opponent", 22, 8, -0.4, 0),
      ...line("o3", "opponent", 22, 13, -0.4, 0),
      ...line("ogk", "opponent", 28, 9, -0.1, 0),
    ],
  };
}

function codes(result: ReturnType<typeof evaluateKinematicPlausibility>) {
  return new Set(result.kinematic_fail_reasons.map((reason) => reason.code));
}

describe("Power Soccer kinematic constants", () => {
  it("uses the 10 km/h chair cap rather than a ~10 mph ceiling", () => {
    expect(kmhToMps(10)).toBeCloseTo(2.778, 3);
    expect(CHAIR_CAP_MPS_ROUNDED).toBe(2.78);
    expect(CHAIR_CAP_MPS_ROUNDED).toBeLessThan(4.2);
  });
});

describe("evaluateKinematicPlausibility", () => {
  it("passes a slow, spaced, fully occupied floor", () => {
    const floor = plausibleFloor();
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(result.kinematic_gate).toBe("pass");
    expect(result.kinematic_fail_reasons).toEqual([]);
    expect(result.median_players).toBeGreaterThanOrEqual(4);
  });

  it("fails step speed above 4.0 m/s", () => {
    const floor = plausibleFloor();
    floor.ducks = floor.ducks.filter((sample) => sample.id !== "d1");
    floor.ducks.push(...line("d1", "ducks", 4, 3, 4.2, 0));
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(result.kinematic_gate).toBe("fail");
    expect(codes(result).has("KIN_SPEED")).toBe(true);
  });

  it("fails a teleport jump of at least 3.5 m within 1 s", () => {
    const floor = plausibleFloor();
    floor.ducks = floor.ducks.filter((sample) => sample.id !== "d1");
    floor.ducks.push(
      chair("d1", "ducks", 0, 4, 3),
      chair("d1", "ducks", 1, 7.6, 3),
      chair("d1", "ducks", 2, 8, 3),
      chair("d1", "ducks", 3, 8.4, 3),
      chair("d1", "ducks", 4, 8.8, 3),
    );
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(codes(result).has("KIN_TELEPORT")).toBe(true);
  });

  it("fails three consecutive steps above the 10 km/h cap", () => {
    const floor = plausibleFloor();
    floor.ducks = floor.ducks.filter((sample) => sample.id !== "d1");
    floor.ducks.push(...line("d1", "ducks", 4, 3, 3.0, 0));
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(result.kinematic_gate).toBe("fail");
    expect(codes(result).has("KIN_PHYS_CAP")).toBe(true);
    expect(codes(result).has("KIN_SPEED")).toBe(false);
  });

  it("fails acceleration above 4.0 m/s²", () => {
    const floor = plausibleFloor();
    floor.ducks = floor.ducks.filter((sample) => sample.id !== "d1");
    floor.ducks.push(
      chair("d1", "ducks", 0, 4, 3),
      chair("d1", "ducks", 0.5, 4, 3),
      chair("d1", "ducks", 1.0, 5.5, 3),
      chair("d1", "ducks", 2.0, 6.0, 3),
      chair("d1", "ducks", 3.0, 6.4, 3),
      chair("d1", "ducks", 4.0, 6.8, 3),
    );
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(codes(result).has("KIN_ACCEL")).toBe(true);
  });

  it("fails rapid back-and-forth oscillation", () => {
    const floor = plausibleFloor();
    floor.ducks = floor.ducks.filter((sample) => sample.id !== "d1");
    floor.ducks.push(
      chair("d1", "ducks", 0, 4, 3),
      chair("d1", "ducks", 1, 6.2, 3),
      chair("d1", "ducks", 2, 4.1, 3),
      chair("d1", "ducks", 3, 6.3, 3),
      chair("d1", "ducks", 4, 4.2, 3),
    );
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(codes(result).has("KIN_OSCILLATION")).toBe(true);
  });

  it("fails chair overlap under 0.55 m", () => {
    const floor = plausibleFloor();
    floor.opponents = floor.opponents.filter((sample) => sample.id !== "o1");
    floor.opponents.push(...line("o1", "opponent", 4.3, 3, 0.4, 0));
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(codes(result).has("KIN_OVERLAP")).toBe(true);
  });

  it("fails 3-chair crowding inside 1.20 m", () => {
    const floor = plausibleFloor();
    floor.ducks = [
      ...line("d1", "ducks", 10, 9, 0, 0),
      ...line("d2", "ducks", 10.7, 9, 0, 0),
      ...line("d3", "ducks", 10.35, 9.6, 0, 0),
      ...line("gk", "ducks", 2, 9, 0, 0),
    ];
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(codes(result).has("KIN_CLUSTER")).toBe(true);
  });

  it("fails an empty or sparse floor with median players below 4", () => {
    const result = evaluateKinematicPlausibility({
      window: WINDOW,
      ducks: line("d1", "ducks", 4, 3, 0.2, 0),
      opponents: line("o1", "opponent", 22, 8, -0.2, 0),
      coordinateSystem: "meters",
    });
    expect(codes(result).has("KIN_COUNT")).toBe(true);
  });

  it("fails missing_ducks(0) and missing_opponents(0)", () => {
    const ducksOnly = evaluateKinematicPlausibility({
      window: WINDOW,
      ducks: plausibleFloor().ducks,
      opponents: [],
      coordinateSystem: "meters",
    });
    expect(ducksOnly.kinematic_fail_reasons.some((reason) => reason.detail === "missing_opponents(0)")).toBe(true);

    const opponentsOnly = evaluateKinematicPlausibility({
      window: WINDOW,
      ducks: [],
      opponents: plausibleFloor().opponents,
      coordinateSystem: "meters",
    });
    expect(opponentsOnly.kinematic_fail_reasons.some((reason) => reason.detail === "missing_ducks(0)")).toBe(true);
  });

  it("fails missing 2D tracks as unauditable", () => {
    const result = evaluateKinematicPlausibility({ window: WINDOW });
    expect(result.kinematic_gate).toBe("fail");
    expect(codes(result).has("KIN_UNAUDITABLE")).toBe(true);
  });

  it("checks opponent tracks instead of skipping them", () => {
    const floor = plausibleFloor();
    floor.opponents = floor.opponents.filter((sample) => sample.id !== "o1");
    floor.opponents.push(
      chair("o1", "opponent", 0, 22, 3),
      chair("o1", "opponent", 1, 26.2, 3),
      chair("o1", "opponent", 2, 26.4, 3),
      chair("o1", "opponent", 3, 26.6, 3),
      chair("o1", "opponent", 4, 26.8, 3),
    );
    const result = evaluateKinematicPlausibility({ window: WINDOW, ...floor, coordinateSystem: "meters" });
    expect(result.kinematic_fail_reasons.some((reason) => reason.team === "opponent" && reason.code === "KIN_SPEED")).toBe(
      true,
    );
  });

  it("converts 0–100 court coordinates before measuring speed", () => {
    const floor = plausibleFloor();
    const toCourt = (sample: TrackSample): TrackSample => ({
      ...sample,
      x: (sample.x / 30) * 100,
      y: (sample.y / 18) * 100,
    });
    const result = evaluateKinematicPlausibility({
      window: WINDOW,
      ducks: floor.ducks.map(toCourt),
      opponents: floor.opponents.map(toCourt),
      coordinateSystem: "court100",
    });
    expect(result.kinematic_gate).toBe("pass");
  });
});
