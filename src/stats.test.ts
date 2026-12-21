import { describe, expect, it } from "vitest";
import { STAT_DEFINITIONS, csvEscape } from "./stats";

describe("stat definitions", () => {
  it("includes left and right directional pass/dribble stats", () => {
    expect(STAT_DEFINITIONS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "Lft", label: "Pass/Dribble Left", valueType: "integer" }),
        expect.objectContaining({ code: "Rgt", label: "Pass/Dribble Right", valueType: "integer" }),
      ]),
    );
  });

  it("includes applicable DataMB-inspired power soccer stat defaults", () => {
    expect(STAT_DEFINITIONS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "ProgP", label: "Progressive Pass" }),
        expect.objectContaining({ code: "ProgC", label: "Progressive Carry" }),
        expect.objectContaining({ code: "KP", label: "Key Pass" }),
        expect.objectContaining({ code: "Int", label: "Interception" }),
        expect.objectContaining({ code: "Blk", label: "Shot Block" }),
        expect.objectContaining({ code: "2o1F", label: "2-on-1 Forced" }),
        expect.objectContaining({ code: "GAP", label: "Goal Area Positioning Offense" }),
      ]),
    );
  });

  it("excludes soccer-only defaults that do not apply to power soccer", () => {
    const labels = STAT_DEFINITIONS.map((definition) => definition.label.toLowerCase()).join(" ");
    expect(labels).not.toContain("aerial");
    expect(labels).not.toContain("offside");
    expect(labels).not.toContain("headed");
  });

  it("keeps stat abbreviations unique", () => {
    const codes = STAT_DEFINITIONS.map((definition) => definition.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("includes power-soccer PCO+, SPW+, and Quick Restart stats", () => {
    expect(STAT_DEFINITIONS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "pco-capitalized",
          code: "PCO+",
          label: "PCO Capitalized",
          valueType: "integer",
          tone: "possession",
          active: true,
        }),
        expect.objectContaining({
          id: "set-piece-won-dangerous",
          code: "SPW+",
          label: "Set Piece Won (Dangerous Zone)",
          valueType: "integer",
          tone: "attack",
          active: true,
        }),
        expect.objectContaining({
          id: "quick-restart",
          code: "QR",
          label: "Quick Restart (<= 3.0s)",
          valueType: "integer",
          tone: "possession",
          active: true,
        }),
      ]),
    );
  });

  it("documents PCO+, SPW+, and QR with power-soccer rating criteria", () => {
    const byCode = Object.fromEntries(STAT_DEFINITIONS.map((definition) => [definition.code, definition]));

    expect(byCode["PCO+"]?.detail).toMatch(/Possession-Control Opportunity/i);
    expect(byCode["PCO+"]?.detail).toMatch(/uncontrolled\/contested 1v1/i);
    expect(byCode["SPW+"]?.detail).toMatch(/attacking zone/i);
    expect(byCode["SPW+"]?.detail).toMatch(/turnover or misplaced pass/i);
    expect(byCode.QR?.detail).toMatch(/<= 3\.0 s/);
    expect(byCode.QR?.detail).toMatch(/SET_SETUP_TEMPO/);
  });
});

describe("CSV helpers", () => {
  it("escapes commas, quotes, and newlines", () => {
    expect(csvEscape('left, "right"\nside')).toBe('"left, ""right""\nside"');
  });
});
